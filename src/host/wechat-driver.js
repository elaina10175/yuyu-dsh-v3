import { spawn } from 'node:child_process';
import { glob, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { workerEnvironment } from './bridge-runtime.js';

const helper = fileURLToPath(new URL('../../transport/python/wizard_helper.py', import.meta.url));
const requirements = path.join(path.dirname(helper), 'requirements.txt');
const mirrors = ['https://pypi.tuna.tsinghua.edu.cn/simple', 'https://mirrors.aliyun.com/pypi/simple', 'https://pypi.org/simple'];
export const uploadLimit = 120 * 1024 * 1024;

export function pythonCommand(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /^(?:\\\\|\/\/)/.test(value) ||
      !/^python(?:3(?:\.\d+)?)?(?:\.exe)?$/i.test(path.basename(value))) {
    throw Error('请选择本机 Python 解释器');
  }
  return value;
}

// Windows 用裸命令启动时优先查工作目录。系统解释器只从 PATH 解析。
async function systemPython(env) {
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(dir) || /^(?:\\\\|\/\/)/.test(dir)) continue;
    const file = path.join(dir, process.platform === 'win32' ? 'python.exe' : 'python');
    if (await stat(file).then(s => s.isFile(), () => false)) return file;
  }
}

export async function pythonCandidates(home, executable = process.execPath, env = process.env) {
  const base = path.dirname(executable);
  const paths = new Set([path.join(home, 'venv', 'Scripts', 'python.exe'), path.join(base, 'python.exe')]);
  const roots = new Set([path.join(base, 'resources'), process.resourcesPath]);
  if (env.LOCALAPPDATA) roots.add(path.join(env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'resources'));
  if (env.ProgramFiles) roots.add(path.join(env.ProgramFiles, 'DeepSeek Harness', 'resources'));
  for (const root of roots) {
    if (!root) continue;
    const cwd = path.join(root, 'runtime', 'primary-runtime');
    for await (const item of glob('**/python.exe', { cwd })) paths.add(path.join(cwd, item));
  }
  const available = [];
  for (const file of paths) {
    if (await stat(file).then(s => s.isFile(), () => false)) available.push(file);
  }
  const system = await systemPython(env);
  if (system && !available.includes(system)) available.push(system);
  return available;
}

// 不转发子进程原始日志、命令行或异常，pip 仅上报已知进度。
export function runPython(python, args, { cwd, timeout = 30000, progress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(python, ['-B', ...args], {
      cwd, windowsHide: true, env: workerEnvironment(), signal, timeout,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (progress) {
        if (/Installing collected packages/.test(chunk)) progress('正在安装依赖');
        else if (/Downloading|Collecting/.test(chunk)) progress('正在获取依赖');
      } else {
        output += chunk;
        if (output.length > 4 * 1024 * 1024) child.kill();
      }
    });
    const fail = () => reject(Error('Python 执行失败或超时'));
    child.once('error', fail);
    child.once('close', code => code === 0 ? resolve(output) : fail());
  });
}

function offlinePackage(values, upload) {
  const { filePath, fileName, base64 } = values;
  const data = upload ?? (typeof base64 === 'string' ? Buffer.from(base64, 'base64') : null);
  const name = data ? fileName : filePath;
  if (typeof name !== 'string' || !/\.(whl|zip)$/i.test(name) || /[\0\r\n]/.test(name)) {
    throw Error('仅支持 .whl 或 .zip 离线包');
  }
  if (data) {
    if (!data.length || data.length > uploadLimit || !/^[\w.+-]+\.(whl|zip)$/i.test(name)) throw Error('上传文件名或大小无效');
  } else if (!path.isAbsolute(name) || /^(?:\\\\|\/\/)/.test(name)) throw Error('请填写本机离线包的完整路径');
  return { name, data };
}

export function createDriverManager({ home, run = runPython, candidates = pythonCandidates, signal }) {
  const venv = path.join(home, 'venv');
  const pythonPath = path.join(venv, 'Scripts', 'python.exe');
  let job = { state: 'idle', mode: null, step: '', logs: [], error: null };
  let lastProbe = [];
  const snapshot = () => ({ ...job, logs: [...job.logs] });

  async function invoke(python, action, args = [], timeout = 30000) {
    await mkdir(home, { recursive: true });
    try {
      const output = await run(pythonCommand(python), [helper, '--action', action, ...args], { cwd: home, timeout, signal });
      return JSON.parse(output);
    } catch {
      throw Error('向导调用失败，请检查 Python 环境或稍后重试');
    }
  }

  async function probe(selected) {
    if (selected === 'python') {
      selected = await systemPython(process.env);
      if (!selected) throw Error('系统 PATH 中未找到 Python');
    }
    const paths = selected ? [pythonCommand(selected)] : await candidates(home);
    const results = await Promise.all(paths.map(async file => {
      try {
        const info = await invoke(file, 'probe', [], 12000);
        if (info.ok) return { ...info, pythonPath: file };
      } catch { /* 继续尝试其他解释器。 */ }
    }));
    lastProbe = results.filter(Boolean);
    return lastProbe;
  }

  const ready = info => info.workerCompatible !== false && info.installed && info.dbImportable && info.uiaImportable;
  const preferred = list => list.find(ready) ?? list.find(p => p.workerCompatible !== false && p.canCreateVenv) ?? list[0];

  async function select(selected, forWorker = false) {
    if (selected && selected !== 'python' && !forWorker) return pythonCommand(selected);
    const list = await probe(selected);
    let info = preferred(list);
    // 若用户显式传了未装驱动的基础 Python，但托管 venv 已就绪，则自动优先选用已就绪的托管 venv。
    if (forWorker && selected && (!info || !ready(info))) {
      const all = await probe();
      const better = preferred(all);
      if (better && ready(better)) info = better;
    }
    if (!info) throw Error('未找到可用的 Python，请安装 Python 或选择解释器');
    if (forWorker && !ready(info)) throw Error('请先安装驱动，并选择可用的 64 位 Python 3.12');
    return info.pythonPath;
  }

  function progress(message) {
    if (job.step === message) return;
    job.step = message;
    job.logs.push(message);
    if (job.logs.length > 20) job.logs.shift();
  }

  async function install(values, pkg) {
    await mkdir(home, { recursive: true });
    const temp = await mkdtemp(path.join(home, 'driver-'));
    const execute = (python, args) => run(python, args, { cwd: temp, progress, timeout: 180000, signal });
    try {
      let file;
      if (pkg) {
        file = pkg.data ? path.join(temp, pkg.name) : pkg.name;
        if (pkg.data) await writeFile(file, pkg.data, { flag: 'wx', mode: 0o600 });
        if (!await stat(file).then(s => s.isFile(), () => false)) throw Error('离线包不存在');
      }
      const creatingMarker = path.join(venv, '.venv-creating');
      const hasVenv = await stat(pythonPath).then(s => s.isFile(), () => false);
      const interruptedVenv = await stat(creatingMarker).then(s => s.isFile(), () => false);
      if (interruptedVenv) {
        progress('检测到未完成虚拟环境，正在重建');
        await rm(venv, { recursive: true, force: true });
      }
      if (!hasVenv || interruptedVenv) {
        progress('创建 Python 虚拟环境');
        let options = await probe(values.pythonPath);
        let base = options.find(p => p.workerCompatible !== false && p.canCreateVenv !== false);
        if (!base && values.pythonPath) {
          options = await probe();
          base = options.find(p => p.workerCompatible !== false && p.canCreateVenv !== false);
        }
        if (!base) throw new InstallError('请选择带 venv 和 ensurepip 的 64 位 Python 3.12');
        await mkdir(venv, { recursive: true });
        await writeFile(creatingMarker, String(Date.now()), 'utf8');
        try {
          await execute(pythonCommand(base.pythonPath), ['-m', 'venv', venv]);
          await rm(creatingMarker, { force: true });
        } catch (err) {
          await rm(venv, { recursive: true, force: true }).catch(() => {});
          throw err;
        }
      }
      const pip = ['-m', 'pip', '--isolated', '--disable-pip-version-check', 'install', '--upgrade'];
      if (file) {
        if (/\.zip$/i.test(file)) {
          progress('校验并解压离线 ZIP');
          const unpack = await invoke(pythonPath, 'unpack-wheels', ['--archive', file, '--workdir', temp], 60000);
          if (!unpack.ok) throw new InstallError('离线 ZIP 无效或路径不安全');
          progress('安装离线 wheel 依赖包');
          await execute(pythonPath, [...pip, '--no-index', '--find-links', temp, '--only-binary=:all:', '-r', requirements]);
        } else {
          // 单 .whl 文件导入：先尝试从同目录离线全量安装；若缺失外部依赖则通过镜像补装运行依赖后离线安装单 .whl；纯无网时直接 --no-deps 安装并交由 probe 核验。
          const localDir = path.dirname(file);
          let installedSingle = false;
          try {
            progress('安装离线 wheel');
            await execute(pythonPath, [...pip, '--no-index', '--find-links', localDir, '--only-binary=:all:', '-r', requirements, file]);
            installedSingle = true;
          } catch {
            // 优先只装本地单包（如果 venv 已装齐依赖即可零联网完成），否则通过镜像补装公共依赖后再装本地 .whl
            try {
              progress('离线安装本地驱动 wheel');
              await execute(pythonPath, [...pip, '--no-index', '--no-deps', '--force-reinstall', file]);
              const preCheck = await invoke(pythonPath, 'probe').catch(() => null);
              if (preCheck?.ok && ready(preCheck)) installedSingle = true;
            } catch {}
            if (!installedSingle) {
              const { readFile } = await import('node:fs/promises');
              const reqText = await readFile(requirements, 'utf8').catch(() => '');
              const depLines = reqText.split(/\r?\n/).filter(l => l.trim() && !l.trim().startsWith('#') && !/^wechatauto-replica\b/i.test(l.trim()));
              const depsFile = path.join(temp, 'deps-only.txt');
              await writeFile(depsFile, depLines.join('\n') + '\n', 'utf8');
              let depsOk = false;
              for (const mirror of mirrors) {
                progress('补装公共依赖 ' + new URL(mirror).hostname);
                try {
                  await execute(pythonPath, [...pip, '--retries', '1', '--timeout', '15', '--index-url', mirror, '-r', depsFile]);
                  depsOk = true;
                  break;
                } catch {
                  signal?.throwIfAborted();
                }
              }
              if (!depsOk) throw new InstallError('单个 .whl 缺少运行依赖且当前无法联网补装，请上传含全部依赖的离线 .zip 包');
              progress('安装本地驱动 wheel');
              await execute(pythonPath, [...pip, '--no-index', '--no-deps', '--force-reinstall', file]);
            }
          }
        }
      } else {
        for (const mirror of mirrors) {
          progress('连接 ' + new URL(mirror).hostname);
          try {
            await execute(pythonPath, [...pip, '--retries', '1', '--timeout', '15', '--index-url', mirror,
              'wechatauto-replica', '-r', requirements]);
            break;
          } catch {
            signal?.throwIfAborted();
            if (mirror === mirrors.at(-1)) throw Error('所有安装源均失败');
          }
        }
      }
      progress('验证驱动接口');
      const info = await invoke(pythonPath, 'probe');
      if (!info.ok || !ready(info)) throw new InstallError('请检查 Python 3.12 位数、驱动接口与严格哈希校验设置');
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }

  function start(values, upload) {
    if (job.state === 'running') throw Error('已有驱动安装任务正在运行');
    const mode = values.mode ?? 'online';
    if (!['online', 'offline'].includes(mode)) throw Error('安装模式无效');
    const pkg = mode === 'offline' ? offlinePackage(values, upload) : null;
    job = { state: 'running', mode, step: '', logs: [], error: null };
    progress(values.upgrade ? '检查驱动更新' : '准备安装驱动');
    install(values, pkg).then(() => {
      progress('驱动安装完成');
      job.state = 'done';
    }, error => {
      job.state = 'error';
      job.error = error instanceof InstallError ? error.message :
        job.step + '失败，请检查 Python 环境、' + (pkg ? '离线包路径和依赖是否完整' : '网络和安装源');
    });
    return { ok: true, installJob: snapshot(), pythonPath };
  }
  // 安装时反复导入驱动会在 Windows 上锁住正在更新的二进制依赖。
  const statusProbe = selected => job.state === 'running' ? lastProbe : probe(selected);
  return { invoke, statusProbe, select, preferred, start, snapshot };
}

class InstallError extends Error {}
