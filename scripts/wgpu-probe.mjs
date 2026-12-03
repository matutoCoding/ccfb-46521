// WebGPU 专项探针：加载预览页，收集全部控制台消息，判断 WebGPU 路径为何回退
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shotDir = resolve(root, 'scripts/shots');
mkdirSync(shotDir, { recursive: true });
const profileDir = resolve(root, '.tmp-wgpu-profile');
mkdirSync(profileDir, { recursive: true });
const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:5181/';
const PORT = 9344;
const chromePath = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => existsSync(p));
const headed = process.env.SMOKE_HEADED === '1';
const args = [
  ...(headed ? [] : ['--headless=new']),
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profileDir}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  '--window-size=1600,1000', '--force-device-scale-factor=1',
  '--enable-unsafe-webgpu', '--enable-unsafe-swiftshader',
  'about:blank',
];
const chrome = spawn(chromePath, args, { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(url, t = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < t) { try { if ((await fetch(url)).ok) return; } catch {} await sleep(500); }
  throw new Error('timeout ' + url);
}
await waitFor(`http://127.0.0.1:${PORT}/json/version`);
const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
let page = targets.find((t) => t.type === 'page');
const cdp = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { cdp.onopen = res; cdp.onerror = rej; });
let id = 0; const pending = new Map();
const logs = [];
cdp.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
  else if (m.method === 'Runtime.consoleAPICalled') {
    logs.push(`[console.${m.params.type}] ` + m.params.args.map((a) => a.value ?? a.description ?? JSON.stringify(a.preview?.properties ?? '')).join(' '));
  } else if (m.method === 'Runtime.exceptionThrown') {
    logs.push('[exception] ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
  } else if (m.method === 'Log.entryAdded') {
    logs.push(`[log.${m.params.entry.level}] ${m.params.entry.text} ${m.params.entry.url ?? ''}`);
  }
};
function send(method, params = {}) { const my = ++id; return new Promise((res, rej) => { pending.set(my, { res, rej }); cdp.send(JSON.stringify({ id: my, method, params })); }); }
async function ev(expr) { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; }

await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
await send('Page.navigate', { url: BASE + '#/preview/pat-peony' });
let backend = 'pending';
for (let i = 0; i < 30; i++) {
  await sleep(1000);
  backend = await ev(`window.__luodianPreview?.backend ?? 'pending'`).catch(() => 'err');
  if (backend !== 'pending') break;
}
await sleep(3000);
const info = await ev(`({
  backend: window.__luodianPreview?.backend,
  fps: window.__luodianPreview?.getFps?.() ?? null,
  gpu: !!navigator.gpu,
  hasCanvas: !!document.querySelector('.preview-stage canvas'),
  chip: document.querySelector('#pv-backend')?.textContent,
  fpsChip: document.querySelector('#pv-fps b')?.textContent,
  stageSize: (()=>{const c=document.querySelector('.preview-stage canvas'); const r=c?.getBoundingClientRect(); return r?{w:r.width,h:r.height}:null;})(),
})`);
const shot = await send('Page.captureScreenshot', { format: 'png' });
writeFileSync(resolve(shotDir, headed ? 'wgpu-probe-headed.png' : 'wgpu-probe-headless.png'), Buffer.from(shot.data, 'base64'));
writeFileSync(resolve(shotDir, 'wgpu-probe.log'), logs.join('\n'), 'utf8');
console.log('RESULT', JSON.stringify(info, null, 2));
console.log('BACKEND =', backend);
console.log('--- 相关日志 ---');
console.log(logs.filter((l) => /webgpu|wgpu|shader|gpu|dawn|naga|error|exception|fallback|回退|初始化/i.test(l)).slice(0, 40).join('\n') || '(无相关日志)');
console.log('--- 全部日志条数', logs.length);
cdp.close(); chrome.kill();
process.exit(0);
