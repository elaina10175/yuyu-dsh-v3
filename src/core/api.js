import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { CoreRequestError, isCoreId, matchesCore, publicSnapshot } from './protocol.js';

const requestLimit = 65_536;
const forbidden = () => new CoreRequestError(403, 'core.forbidden', '当前连接没有此操作权限', '请核对本机适配器登记');
const badInput = () => new CoreRequestError(400, 'core.invalid-request', '请求不符合羽羽 Core v1 协议', '请检查适配器版本和请求字段');
const oversized = () => new CoreRequestError(413, 'core.request-too-large', '请求超过本机接口大小限制', '请缩短输入文字');

function requestFailure(error) {
  if (error instanceof CoreRequestError) return error;
  if (error?.code === 'ERR_SQLITE_ERROR') {
    return new CoreRequestError(503, 'core.storage-unavailable', 'Core 无法读写回合账本', '请检查磁盘与权限后重启 Core');
  }
  return new CoreRequestError(500, 'core.internal', '羽羽 Core 暂时无法处理请求', '请检查 Core 运行状态后重试');
}

function json(res, status, value) {
  const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
  if (value !== undefined) headers['content-type'] = 'application/json; charset=utf-8';
  res.writeHead(status, headers);
  res.end(value === undefined ? undefined : JSON.stringify(value));
}

async function readBody(req, schema) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new CoreRequestError(415, 'core.content-type', '需要 JSON 请求', '请设置 Content-Type 为 application/json');
  }
  if (Number(req.headers['content-length']) > requestLimit) throw oversized();
  let length = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > requestLimit) throw oversized();
    chunks.push(chunk);
  }
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw badInput();
  }
  if (schema ? !matchesCore(schema, value) : value === null || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length) {
    throw badInput();
  }
  return value;
}

function requireCapability(identity, capability) {
  if (!identity.capabilities.includes(capability)) throw forbidden();
}

async function publishDiscovery(file, info) {
  if (!file) return;
  const temp = `${file}.${info.generation}.pending`;
  await mkdir(path.dirname(file), { recursive: true });
  try {
    await writeFile(temp, JSON.stringify(info) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

export async function startCoreApi({ turns, authenticate, health, snapshot, native, accepting = () => true, port = 0, discoveryFile = null }) {
  let endpoint;
  let lastSeenAt = null;
  let closing;
  const generation = randomUUID();

  async function handle(req, res) {
    try {
      if (req.socket.remoteAddress !== '127.0.0.1' || req.headers.host !== new URL(endpoint).host || req.headers.origin !== undefined) {
        throw forbidden();
      }
      const bearer = /^Bearer ([A-Za-z0-9._~+\/-]{1,512}={0,2})$/u.exec(req.headers.authorization ?? '');
      const registration = () => {
        const identity = bearer ? authenticate(bearer[1]) : null;
        if (!identity || !matchesCore('identity', identity)) {
          throw new CoreRequestError(401, 'core.unauthenticated', '本机 Core 凭据无效', '请从本机配置重新加载凭据');
        }
        if (identity.channel !== 'coopanion' || identity.conversationId !== 'desktop-private') throw forbidden();
        return identity;
      };
      const identity = registration();
      lastSeenAt = Date.now();
      turns.wake(identity);

      const [route, query, extra] = req.url.split('?');
      if (extra !== undefined || (query !== undefined && route !== '/v1/stream')) throw badInput();
      const nativeRequest = async (capability, schema, handler) => {
        requireCapability(identity, capability);
        if (!handler) throw new CoreRequestError(404, 'core.route-not-found', '当前 Core 未启用此接口', '请核对桌宠适配器版本');
        const body = await readBody(req, schema);
        const current = registration();
        requireCapability(current, capability);
        if (!accepting()) throw new CoreRequestError(503, 'core.adapter-paused', '桌宠渠道已暂停', '请在羽羽面板恢复桌宠渠道');
        const controller = new AbortController();
        res.once('close', () => controller.abort());
        const value = await handler(body, current, AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]));
        if (!res.destroyed) json(res, 200, value);
      };
      switch (`${req.method} ${route}`) {
        case 'POST /v1/native/context':
          return await nativeRequest('context:read', 'nativeContext', native?.prepare);
        case 'POST /v1/native/context/check':
          return await nativeRequest('context:read', 'nativeContextCheck', native?.check);
        case 'POST /v1/native/memory/command':
          return await nativeRequest('memory:command', 'event', native?.command);
        case 'POST /v1/native/memory/dialogue':
          return await nativeRequest('memory:dialogue', 'nativeDialogue', native?.dialogue);
        case 'GET /v1/health': {
          const status = health();
          if (!matchesCore('health', status)) throw new Error('Invalid Core health response');
          return json(res, 200, status);
        }
        case 'GET /v1/persona/snapshot':
          requireCapability(identity, 'persona:read');
          return json(res, 200, publicSnapshot(snapshot(identity)));
        case 'POST /v1/events': {
          const event = await readBody(req, 'event');
          const identity = registration();
          if (event.channel !== identity.channel || event.epoch !== identity.epoch || event.conversationId !== identity.conversationId) throw forbidden();
          requireCapability(identity, `event:${event.type}`);
          if (!event.payload.text.trim()) throw badInput();
          if (!accepting()) throw new CoreRequestError(503, 'core.adapter-paused', '桌宠渠道已暂停', '请在羽羽面板恢复桌宠渠道');
          const result = turns.accept(event, identity);
          return json(res, result.duplicate ? 200 : 202, result);
        }
        case 'GET /v1/stream': {
          requireCapability(identity, 'reply:read');
          const match = /^cursor=(0|[1-9]\d{0,15})$/u.exec(query ?? '');
          if (!match || !matchesCore('cursor', Number(match[1]))) throw badInput();
          const controller = new AbortController();
          res.once('close', () => controller.abort());
          const stream = await turns.stream(Number(match[1]), identity, controller.signal);
          if (!res.destroyed) return json(res, 200, stream);
          return;
        }
        case 'POST /v1/receipts': {
          const receipt = await readBody(req, 'receipt');
          const identity = registration();
          requireCapability(identity, 'receipt:write');
          turns.receipt(receipt, identity);
          return json(res, 204);
        }
        default: {
          const cancel = /^\/v1\/turns\/([^/]+)\/cancel$/u.exec(route);
          if (req.method === 'POST' && cancel && isCoreId(cancel[1])) {
            if (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding']) await readBody(req, null);
            const identity = registration();
            requireCapability(identity, 'turn:cancel');
            turns.cancel(cancel[1], identity);
            return json(res, 204);
          }
          throw new CoreRequestError(404, 'core.route-not-found', '找不到此接口', '请核对羽羽 Core v1 的方法和路径');
        }
      }
    } catch (error) {
      if (res.headersSent || res.destroyed) return;
      const failure = requestFailure(error);
      json(res, failure.status, { ok: false, code: failure.code, error: failure.message, hint: failure.hint });
    } finally {
      req.resume();
    }
  }

  const server = createServer({ maxHeaderSize: 8192, requestTimeout: 15_000, headersTimeout: 5000, keepAliveTimeout: 2000,
    connectionsCheckingInterval: 1000 }, handle);
  server.maxConnections = 32;
  const closeServer = () => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      endpoint = `http://127.0.0.1:${server.address().port}`;
      server.removeListener('error', reject);
      resolve();
    });
  });
  try {
    await publishDiscovery(discoveryFile, { protocolVersion: 1, endpoint, generation });
  } catch (error) {
    await closeServer();
    throw error;
  }
  return {
    endpoint,
    generation,
    get lastSeenAt() { return lastSeenAt; },
    close() {
      closing ??= (async () => {
        await closeServer();
        if (!discoveryFile) return;
        try {
          const info = JSON.parse(await readFile(discoveryFile, 'utf8'));
          if (info.generation === generation) await rm(discoveryFile, { force: true });
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      })();
      return closing;
    },
  };
}
