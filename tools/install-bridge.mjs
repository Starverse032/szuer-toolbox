import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { credential } from './local-bridge.mjs';

// Keep the handler independent of the extracted archive. Never execute a URL as a command.
const scheme = 'szuer-bridge';
const source = fileURLToPath(new URL('./local-bridge.mjs', import.meta.url));
const uninstall = process.argv[2] === '--uninstall';
if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) {
  throw Error('This installer requires Windows. Use node tools/local-bridge.mjs for manual startup.');
}
const dir = join(process.env.LOCALAPPDATA, '.szuer-bridge');
const target = join(dir, 'local-bridge.mjs');
const marker = join(dir, 'protocol-command.txt');
const root = 'HKCU\\Software\\Classes\\' + scheme;
const commandKey = root + '\\shell\\open\\command';
const command = '"' + process.execPath + '" "' + target + '" --launch "%1"';
const reg = (...args) => execFileSync(join(process.env.SystemRoot, 'System32', 'reg.exe'), args, {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
});
function present(key) {
  try { reg('query', key); return true; }
  catch (e) { if (e.status === 1) return false; throw e; }
}
function current() {
  if (!existsSync(marker)) return false;
  const saved = readFileSync(marker, 'utf8');
  if (!saved.endsWith('" "' + target + '" --launch "%1"')) return false;
  // Read registry as Unicode even on non-English Windows.
  const ps = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const actual = execFileSync(ps, ['-NoProfile', '-NonInteractive', '-Command',
      "[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-Item 'HKCU:\\Software\\Classes\\szuer-bridge\\shell\\open\\command').GetValue('')"],
      { windowsHide: true, encoding: 'utf8' }).trim();
    return actual === saved;
  } catch {
    return false;
  }
}

async function stopRunningBridge(token) {
  const base = 'http://127.0.0.1:18761/v1';
  try {
    const health = await fetch(base + '/health', { signal: AbortSignal.timeout(1500) });
    if (!health.ok) return;
    const data = await health.json();
    if (data?.service !== 'szuer-cli') return;
    const stop = await fetch(base + '/shutdown', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(1500),
    });
    if (stop.status === 200) {
      console.log('已停止运行中的旧桥接服务，下次点击「启用本地桥接」将启动新版。');
    } else {
      console.log('检测到旧桥接服务仍在运行，请手动关闭旧窗口或注销重新登录后再点击「启用本地桥接」。');
    }
  } catch {
    // 服务未在运行或本机网络不可达，不阻塞安装。
  }
}
const registered = present(root);
if (registered && !current()) throw Error('The URL scheme is already registered by another application.');
if (uninstall) {
  if (registered) reg('delete', root, '/f');
  console.log('已移除启动入口，保留配对令牌和本地方案。');
} else {
  mkdirSync(dir, { recursive: true });
  const token = credential();
  copyFileSync(source, target);
  reg('add', root, '/ve', '/d', 'URL:SZUer CLI Bridge', '/f');
  reg('add', root, '/v', 'URL Protocol', '/d', '', '/f');
  reg('add', commandKey, '/ve', '/d', command, '/f');
  writeFileSync(marker, command);
  if (!current()) throw Error('Cannot verify URL handler');
  console.log('已注册当前用户的启动入口。不会开机自启。');
  await stopRunningBridge(token);
  if (!process.argv.includes('--quiet')) console.log('本地配对令牌（仅填入本地方案，请勿分享）\n' + token);
}
