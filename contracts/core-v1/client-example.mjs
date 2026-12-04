import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const [discoveryFile, tokenFile, epoch, text] = process.argv.slice(2);
if (!discoveryFile || !tokenFile || !epoch || !text) {
  console.error('用法：node client-example.mjs <discovery.json> <token-file> <epoch> <text>');
  process.exit(2);
}

async function request(route, event) {
  const { endpoint, protocolVersion } = JSON.parse(await readFile(discoveryFile, 'utf8'));
  if (protocolVersion !== 1 || typeof endpoint !== 'string' || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/u.test(endpoint)) {
    throw new Error('发现文件必须指向本机 Core v1');
  }
  const token = (await readFile(tokenFile, 'utf8')).trim();
  const headers = { authorization: `Bearer ${token}` };
  const options = { headers, signal: AbortSignal.timeout(5000), redirect: 'error' };
  if (event !== undefined) {
    headers['content-type'] = 'application/json';
    options.method = 'POST';
    options.body = JSON.stringify(event);
  }
  const response = await fetch(endpoint + route, options);
  const result = await response.json();
  if (!response.ok) throw new Error(`${result.code ?? response.status} ${result.hint ?? '请检查 Core 连接'}`);
  return result;
}

try {
  const health = await request('/v1/health');
  if (!['ready', 'degraded'].includes(health.state)) throw new Error('羽羽 Core 尚未就绪');
  const event = { protocolVersion: 1, eventId: randomUUID(), channel: 'coopanion', epoch, conversationId: 'desktop-private',
    type: 'user.text', occurredAt: new Date().toISOString(), payload: { text } };
  const { cursor: initialCursor } = await request('/v1/stream?cursor=0');
  const { turnId } = await request('/v1/events', event);
  let cursor = initialCursor;
  const deadline = Date.now() + 30_000;
  let reply;
  while (!reply && Date.now() < deadline) {
    const result = await request(`/v1/stream?cursor=${cursor}`);
    cursor = result.cursor;
    reply = result.actions.find(action => action.turnId === turnId && Date.parse(action.expiresAt) > Date.now());
    if (!reply) await delay(250);
  }
  if (!reply) throw new Error('等待 Core 回复超时');
  process.stdout.write(`${reply.text}\n`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
