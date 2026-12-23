import { spawn, execFile, execFileSync } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const host = '127.0.0.1';
const port = 18761;
const maxBytes = 4 * 1024 * 1024;
const timeout = 150000;

export function credential() {
  const dir = join(process.env.LOCALAPPDATA || homedir(), '.szuer-bridge');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'token');
  if (!existsSync(file)) writeFileSync(file, 'szu-local-' + randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
  const key = readFileSync(file, 'utf8').trim();
  if (!/^szu-local-[a-f0-9]{64}$/.test(key)) throw Error('本地令牌文件格式错误');
  return key;
}

const psCodexCommand = '(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation';
let cachedCodexPath = null;
let codexLookupPromise = null;

function resolveBundledCodex(dir) {
  const trimmed = dir.trim();
  if (!trimmed) return null;
  const bundled = join(trimmed, 'app', 'resources', 'codex.exe');
  return existsSync(bundled) ? bundled : null;
}

function codexPath() {
  if (process.env.SZU_CODEX) return process.env.SZU_CODEX;
  if (cachedCodexPath !== null && (cachedCodexPath === 'codex' || existsSync(cachedCodexPath))) {
    return cachedCodexPath;
  }
  if (process.platform === 'win32') {
    // The Store app can bundle codex.exe without adding it to the user's PATH.
    try {
      const dir = execFileSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command', psCodexCommand,
      ], { windowsHide: true, timeout: 5000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const bundled = resolveBundledCodex(dir);
      if (bundled) {
        cachedCodexPath = bundled;
        return bundled;
      }
    } catch { /* Standalone CLI installations use PATH. */ }
  }
  cachedCodexPath = 'codex';
  return 'codex';
}

function warmCodexPath() {
  if (process.platform !== 'win32' || process.env.SZU_CODEX || cachedCodexPath !== null || codexLookupPromise !== null) {
    return;
  }
  codexLookupPromise = promisify(execFile)('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command', psCodexCommand,
  ], { windowsHide: true, timeout: 5000, encoding: 'utf8' })
    .then(({ stdout }) => {
      cachedCodexPath = resolveBundledCodex(stdout) ?? 'codex';
    })
    .catch(() => {
      cachedCodexPath = 'codex';
    })
    .finally(() => {
      codexLookupPromise = null;
    });
}

function tokenMatches(header, key) {
  if (typeof header !== 'string') return false;
  const actual = Buffer.from(header, 'utf8');
  const expected = Buffer.from('Bearer ' + key, 'utf8');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const slug = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/;
const levels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

function sortUniqueEfforts(efforts) {
  const unique = new Set(efforts.filter(e => levels.includes(e)));
  return levels.filter(e => unique.has(e));
}

export function parseModels(provider, output) {
  if (provider === 'codex') {
    return JSON.parse(output).models.filter(m => m.visibility === 'list' && slug.test(m.slug))
      .map(m => ({
        id: m.slug, label: m.display_name || m.slug, vision: m.input_modalities?.includes('image') ?? false,
        efforts: sortUniqueEfforts((m.supported_reasoning_levels || []).map(e => e.effort)),
      }));
  }
  const models = new Map();
  for (const line of output.split(/\r?\n/)) {
    const [id, name] = line.trim().split(/\t+/);
    if (!name || !slug.test(id)) continue;
    const level = id.split('-').at(-1);
    const variant = levels.includes(level) && name.toLowerCase().endsWith('(' + level + ')');
    const base = variant ? id.slice(0, -level.length - 1) : id;
    const row = models.get(base) || { id: base, label: variant ? name.replace(/\s*\([^()]+\)$/, '') : name, vision: false, efforts: [] };
    if (variant) row.efforts.push(level);
    models.set(base, row);
  }
  return [...models.values()].map(row => ({ ...row, efforts: sortUniqueEfforts(row.efforts) }));
}

export function parseAntigravityResult(text) {
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line) continue;
    let parsed;
    try { parsed = JSON.parse(line); }
    catch { continue; }
    if (parsed?.event !== 'result') continue;
    if (parsed.result?.status !== 'SUCCESS' || !parsed.result.response?.trim()) {
      throw Error('invalid Antigravity result');
    }
    return parsed.result.response.trim();
  }
  throw Error('invalid Antigravity result');
}

const catalogs = new Map();
async function catalog(provider) {
  const cached = catalogs.get(provider);
  if (cached && Date.now() < cached.until) return cached.pending;
  const pending = (async () => {
    const [exe] = command(provider);
    const args = provider === 'codex' ? ['debug', 'models'] : ['models'];
    const { stdout } = await promisify(execFile)(exe, args, {
      windowsHide: true, timeout: 25000, maxBuffer: 12 * 1024 * 1024, cwd: tmpdir(),
    });
    const rows = parseModels(provider, stdout);
    if (!rows.length) throw Error('empty catalog');
    return rows;
  })();
  catalogs.set(provider, { pending, until: Date.now() + 60000 });
  try { return await pending; }
  catch (err) { catalogs.delete(provider); throw err; }
}

export function selection(provider, id, effort, rows) {
  const row = rows.find(m => m.id === id);
  if (!row || (effort && !row.efforts.includes(effort))) return null;
  if (provider === 'antigravity' && row.efforts.length) {
    if (!effort) return null;
    return { id: id + '-' + effort, vision: false };
  }
  return { id, effort, vision: row.vision };
}

export function command(model, choice) {
  const flags = choice ? ['--model', choice.id] : [];
  if (choice?.effort) flags.push('-c', 'model_reasoning_effort="' + choice.effort + '"');
  if (model === 'codex') return [codexPath(), [
    'exec', ...flags, '--ignore-user-config', '--ignore-rules', '--ephemeral', '--skip-git-repo-check',
    '--sandbox', 'read-only', '--no-subagents', '--disable', 'shell_tool', '--disable', 'plugins',
    '-c', 'web_search="disabled"', '-c', 'approval_policy="never"', '--color', 'never', '-',
  ]];
  if (model !== 'antigravity') throw Error('unknown provider');
  const bundled = join(homedir(), '.gemini', 'bin', process.platform === 'win32' ? 'agy.exe' : 'agy');
  const settings = { toolPermission: 'strict', permissions: {
    deny: ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)'],
  }};
  return [process.env.SZU_AGY || (existsSync(bundled) ? bundled : 'agy'), [
    ...flags, '--no-server', '--disable-slash-commands', '--settings', JSON.stringify(settings),
    '--input-format', 'stream-json', '--output-format', 'stream-json',
  ]];
}

function unpack(content, model) {
  if (typeof content === 'string') return { prompt: content, images: [] };
  if (!Array.isArray(content) || content.length > 5 || content[0]?.type !== 'text' ||
      typeof content[0].text !== 'string' || model !== 'codex') return null;
  const images = [];
  for (const part of content.slice(1)) {
    const url = part?.image_url?.url;
    if (part?.type !== 'image_url' || typeof url !== 'string') return null;
    const match = /^data:image\/(png|jpeg|gif|webp);base64,([a-zA-Z0-9+/]+={0,2})$/.exec(url);
    if (!match) return null;
    const data = Buffer.from(match[2], 'base64');
    const magic = { png: '89504e470d0a1a0a', jpeg: 'ffd8ff', gif: '47494638', webp: '52494646' }[match[1]];
    if (data.length > 512 * 1024 || !data.subarray(0, 8).toString('hex').startsWith(magic) ||
        (match[1] === 'webp' && data.toString('ascii', 8, 12) !== 'WEBP')) return null;
    images.push({ type: match[1], data });
  }
  return { prompt: content[0].text, images };
}

export async function run(model, prompt, signal, images = [], choice) {
  const [exe, args] = command(model, choice);
  const cwd = mkdtempSync(join(tmpdir(), 'szuer-'));
  try {
    signal.throwIfAborted();
    if (images.length && model !== 'codex') throw Error('unsupported image input');
    for (const [index, image] of images.entries()) {
      const filename = join(cwd, 'input-' + index + '.' + image.type);
      writeFileSync(filename, image.data, { mode: 0o600 });
      args.splice(1, 0, '--image', filename);
    }
    return await new Promise((resolve, reject) => {
      const env = { ...process.env };
      for (const name of Object.keys(env)) {
        if (/^(OPENAI_API_KEY|CODEX_API_KEY|GOOGLE_API_KEY|GEMINI_API_KEY|NODE_OPTIONS|SZU_.*)$/i.test(name)) delete env[name];
      }
      const child = spawn(exe, args, { cwd, env, windowsHide: true, shell: false, stdio: 'pipe' });
      const chunks = [];
      let size = 0, failure;
      const stop = () => {
        child.kill('SIGKILL');
        if (process.platform === 'win32' && child.pid) {
          const taskkill = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
          execFile(taskkill, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
        }
      };
      signal.addEventListener('abort', stop, { once: true });
      child.on('error', err => { failure = err.code || 'spawn'; });
      child.stdin.on('error', err => { failure = err.code || 'stdin'; });
      child.stderr.resume(); // CLI diagnostics can contain the input and local paths.
      child.stdout.on('data', chunk => {
        size += chunk.length;
        if (size <= maxBytes) chunks.push(chunk);
        else { failure = 'output limit'; stop(); }
      });
      child.once('close', code => {
        signal.removeEventListener('abort', stop);
        const text = Buffer.concat(chunks).toString('utf8').trim();
        if (failure || code !== 0 || !text || signal.aborted) reject(Error(failure || 'exit ' + code));
        else if (model === 'codex') resolve(text);
        else {
          try { resolve(parseAntigravityResult(text)); }
          catch { reject(Error('invalid Antigravity result')); }
        }
      });
      const content = 'Respond only with the requested text. Do not use tools, files, commands, or browsing.\n' + prompt;
      child.stdin.end((model === 'codex' ? content : JSON.stringify({ event: 'user', message: { content } })) + '\n');
    });
  } finally {
    try {
      await rm(cwd, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    } catch (err) {
      console.warn('临时目录清理失败，请检查', cwd, err.code);
    }
  }
}

export function bridge(key, invoke = run, limit = timeout, list = catalog, onShutdown) {
  let busy = false;
  return createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    function send(code, data, extraHeaders = {}) {
      if (res.destroyed) return;
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders });
      res.end(JSON.stringify(typeof data === 'string' ? { error: { message: data } } : data));
    }
    if (req.headers.host !== host + ':' + req.socket.localPort) return send(403, 'Invalid host');
    if (req.method === 'GET' && req.url === '/v1/health') return send(200, { service: 'szuer-cli', version: 2 });
    if (!tokenMatches(req.headers.authorization, key)) return send(401, 'Invalid local token');
    if (req.method === 'POST' && req.url === '/v1/shutdown') {
      send(200, { ok: true });
      onShutdown?.();
      return;
    }
    const query = /^\/v1\/models\/(codex|antigravity)$/.exec(req.url);
    if (req.method === 'GET' && query) {
      try { return send(200, { data: await list(query[1]) }); }
      catch { return send(502, 'Cannot list local models'); }
    }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return send(404, 'Unknown route');
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return send(415, 'Expected JSON');
    let body;
    try {
      const chunks = [];
      let n = 0;
      for await (const chunk of req) {
        if ((n += chunk.length) > maxBytes) return send(413, 'Input too large');
        chunks.push(chunk);
      }
      body = JSON.parse(Buffer.concat(chunks).toString());
    } catch { return send(400, 'Invalid JSON'); }
    const { model, messages } = body || {};
    const [provider, id, effort, extra] = typeof model === 'string' ? model.split(':') : [];
    if (extra !== undefined || !['codex', 'antigravity'].includes(provider) || (model !== provider && !id) || body.stream || body.tools ||
        !Array.isArray(messages) || messages.length !== 1 || messages[0]?.role !== 'user' ||
        !messages[0].content) return send(400, 'Expected one message');
    const input = unpack(messages[0].content, provider);
    if (!input?.prompt.trim() || input.prompt.length > 130000) return send(400, 'Invalid message or unsupported images');
    if (busy) return send(429, 'Local CLI busy', { 'Retry-After': '2' });
    busy = true;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), limit);
    res.once('close', () => {
      if (!res.writableEnded) ctrl.abort();
    });
    try {
      const choice = id ? selection(provider, id, effort, await list(provider)) : undefined;
      if (choice === null || (choice && !choice.vision && input.images.length)) return send(400, 'Unsupported model or effort');
      const content = await invoke(provider, input.prompt, ctrl.signal, input.images, choice);
      send(200, { model, choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] });
    } catch (err) {
      console.error(provider, ctrl.signal.aborted ? '请求取消或超时' : '调用失败 ' + err.message);
      send(ctrl.signal.aborted ? 504 : 502, 'Local CLI failed');
    } finally {
      clearTimeout(timer);
      busy = false;
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--launch') {
    if (process.argv.length !== 4 || process.argv[3] !== 'szuer-bridge://start/') process.exit(1);
    const child = spawn(process.execPath, [process.argv[1], '--background'], {
      detached: true, windowsHide: true, stdio: 'ignore', cwd: tmpdir(),
    });
    child.unref();
    process.exit(0);
  }
  const key = credential();
  const server = bridge(key, run, timeout, catalog, () => {
    server.close();
    setTimeout(() => process.exit(0), 100).unref();
  });
  server.on('error', err => { console.error('服务启动失败', err.code); process.exitCode = 1; });
  server.listen(port, host, () => {
    warmCodexPath();
    if (process.argv[2] === '--background') return;
    console.log('SZUer CLI Bridge  http://' + host + ':' + port + '/v1');
    console.log('本地配对令牌（请勿分享）\n' + key);
    console.log('关闭窗口或按 Ctrl+C 停止。');
  });
}
