// 多角度虹彩截图：固定近顶光源使等效角≈视角，截 pitch 80/55/32 三档，
// 肉眼核对 WebGPU 薄膜干涉色相随视角的蓝移/色相变化。
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shotDir = resolve(root, 'scripts/shots');
mkdirSync(shotDir, { recursive: true });
const profileDir = resolve(root, '.tmp-angle-profile');
mkdirSync(profileDir, { recursive: true });
const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:5181/';
const PORT = 9355;
const chromePath = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => existsSync(p));
const chrome = spawn(chromePath, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profileDir}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  '--window-size=1600,1000', '--force-device-scale-factor=1',
  '--enable-unsafe-webgpu', '--enable-unsafe-swiftshader', 'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(url, t = 30000) { const t0 = Date.now(); while (Date.now() - t0 < t) { try { if ((await fetch(url)).ok) return; } catch {} await sleep(500); } throw new Error('timeout'); }
await waitFor(`http://127.0.0.1:${PORT}/json/version`);
const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const page = targets.find((t) => t.type === 'page');
const cdp = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { cdp.onopen = res; cdp.onerror = rej; });
let id = 0; const pending = new Map();
cdp.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); } };
function send(method, params = {}) { const my = ++id; return new Promise((res, rej) => { pending.set(my, { res, rej }); cdp.send(JSON.stringify({ id: my, method, params })); }); }
async function ev(expr) { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; }
async function shot(name) { const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(resolve(shotDir, name + '.png'), Buffer.from(r.data, 'base64')); console.log('shot', name); }

await send('Runtime.enable'); await send('Page.enable');
await send('Page.navigate', { url: BASE + '#/preview/pat-peony' });
for (let i = 0; i < 30; i++) { await sleep(1000); const b = await ev(`window.__luodianPreview?.backend ?? 'pending'`).catch(() => 'err'); if (b === 'webgpu' || b === 'canvas2d') { console.log('backend', b); break; } }
await sleep(2500);
// 近顶光源 → 干涉等效角主要由视角决定
await ev(`window.__luodianPreview.setLight(0, 88)`);
await sleep(800);
for (const pitch of [80, 55, 32]) {
  await ev(`window.__luodianPreview.setView(0, ${pitch})`);
  await sleep(1400); // 等 GPU 帧与颜色稳定
  await shot(`angle-pitch${pitch}`);
  const info = await ev(`({ theta: document.querySelector('#pv-theta')?.textContent, fps: document.querySelector('#pv-fps b')?.textContent })`);
  console.log('pitch', pitch, JSON.stringify(info));
}
cdp.close(); chrome.kill();
process.exit(0);
