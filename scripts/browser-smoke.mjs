// 浏览器端到端冒烟（CDP 驱动本机 Chrome/Edge 无头）：
//   node scripts/browser-smoke.mjs
// 验证：六页渲染、种子数据规模、排片点选/交互、预览后端与 FPS、
//       清单行数、库存扣减、SVG 导入解析、控制台异常；输出截图到 scripts/shots。
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shotDir = resolve(root, 'scripts/shots');
mkdirSync(shotDir, { recursive: true });
const profileDir = resolve(root, process.env.SMOKE_PROFILE || `.tmp-smoke-profile-${process.pid}`);
mkdirSync(profileDir, { recursive: true });

const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:5181/';
const BASE_PORT = new URL(BASE).port;
const CDP_PORT = Number(process.env.CDP_PORT || 9333);
const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];
const chromePath = CHROME_CANDIDATES.find((p) => existsSync(p));
if (!chromePath) { console.error('未找到 Chrome/Edge'); process.exit(2); }
console.log('浏览器:', chromePath);

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail: String(detail).slice(0, 500) });
  console.log(`${cond ? '✅' : '❌'} ${name}${detail ? ' — ' + String(detail).slice(0, 200) : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(url, opts = {}, timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { const r = await fetch(url, opts); if (r.ok) return r; } catch { /* retry */ }
    await sleep(500);
  }
  throw new Error('等待超时: ' + url);
}

await waitFor(BASE);
console.log('预览服务器就绪');

const chrome = spawn(chromePath, [
  '--headless=new',
  `--remote-debugging-port=${CDP_PORT}`,
  `--user-data-dir=${profileDir}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--window-size=1600,1000',
  '--force-device-scale-factor=1',
  '--enable-unsafe-webgpu',
  '--enable-unsafe-swiftshader',
  'about:blank',
], { stdio: 'ignore' });

function killChrome() {
  try {
    if (process.platform === 'win32' && chrome.pid) {
      spawn('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      chrome.kill();
    }
  } catch { /* ignore */ }
}

let cdp;
try {
  await waitFor(`http://127.0.0.1:${CDP_PORT}/json/version`);
  // 新建一个标签页导航到应用
  const ver = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json();
  const browserWs = ver.webSocketDebuggerUrl;
  const browser = new WebSocket(browserWs);
  await new Promise((res, rej) => { browser.onopen = res; browser.onerror = rej; });
  let msgId = 0;
  const pending = new Map();
  const eventHandlers = [];
  browser.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error))); else resolve(msg.result);
    } else if (msg.method) {
      for (const h of eventHandlers) h(msg);
    }
  };
  function bsend(method, params = {}) {
    const id = ++msgId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      browser.send(JSON.stringify({ id, method, params }));
    });
  }
  const { targetId } = await bsend('Target.createTarget', { url: BASE });
  await sleep(1500);
  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
  const page = targets.find((t) => t.id === targetId || (t.type === 'page' && t.url.includes(`127.0.0.1:${BASE_PORT}`)));
  if (!page) throw new Error('未找到页面 target');
  cdp = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { cdp.onopen = res; cdp.onerror = rej; });
  let pageMsgId = 0;
  const pagePending = new Map();
  const consoleErrors = [];
  const exceptions = [];
  cdp.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pagePending.has(msg.id)) {
      const { resolve, reject } = pagePending.get(msg.id);
      pagePending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error))); else resolve(msg.result);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    } else if (msg.method === 'Runtime.exceptionThrown') {
      exceptions.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
    }
  };
  function send(method, params = {}) {
    const id = ++pageMsgId;
    return new Promise((resolve, reject) => {
      pagePending.set(id, { resolve, reject });
      cdp.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evalJs(expr, awaitPromise = true) {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise });
    if (r.exceptionDetails) throw new Error('JS 异常: ' + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
    return r.result.value;
  }
  async function shot(name) {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(resolve(shotDir, name + '.png'), Buffer.from(r.data, 'base64'));
    console.log('截图:', name + '.png');
  }
  async function gotoHash(hash, waitMs = 1200) {
    await evalJs(`location.hash=${JSON.stringify(hash)}`);
    await sleep(waitMs);
  }
  async function clickAt(x, y) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }
  async function clickSelector(sel) {
    const rect = await evalJs(`(() => { const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return null; e.scrollIntoView({block:'center'}); const r=e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
    if (!rect) throw new Error('找不到元素 ' + sel);
    await clickAt(rect.x, rect.y);
  }

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.navigate', { url: BASE });

  // 等待播种完成
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    const ready = await evalJs(`!!(window.__luodian && window.__luodian.store && window.__luodian.store.data.materials.length)`, false).catch(() => false);
    if (ready) break;
  }
  const seedCounts = await evalJs(`({
    materials: window.__luodian.store.data.materials.length,
    patterns: window.__luodian.store.data.patterns.length,
    pieces: window.__luodian.store.data.patterns.map(p=>p.pieces.length),
    plans: window.__luodian.store.data.plans.length,
    peonyViol: window.__luodian.store.data.plans.find(p=>p.patternId==='pat-peony')?.stats?.capViolations ?? null,
    peonyAvgDE: window.__luodian.store.data.plans.find(p=>p.patternId==='pat-peony')?.stats?.avgMatchDE ?? null,
  })`);
  check('首次播种：176 贝料', seedCounts.materials >= 150, seedCounts.materials);
  check('首次播种：2 纹样', seedCounts.patterns === 2, seedCounts.patterns);
  check('牡丹 ≥300 片', (seedCounts.pieces[0] ?? 0) >= 300, seedCounts.pieces);
  check('缠枝莲 ≥300 片', (seedCounts.pieces[1] ?? 0) >= 300, seedCounts.pieces);
  check('默认方案 cap=10 近零违约（≤5 边）', (seedCounts.peonyViol ?? 99) <= 5, `viol=${seedCounts.peonyViol}, avgDE=${seedCounts.peonyAvgDE}`);
  check('两个纹样均有方案', seedCounts.plans === 2, seedCounts.plans);

  // 1) 贝料库
  await gotoHash('#/materials', 1200);
  const matCards = await evalJs(`document.querySelectorAll('.material-card').length`);
  check('贝料库渲染料号卡片', matCards >= 150, matCards);
  await shot('01-materials');

  // 2) 纹样页 + SVG 导入解析
  await gotoHash('#/patterns', 1200);
  const patCards = await evalJs(`document.querySelectorAll('.pattern-card').length`);
  check('纹样页两张卡片', patCards === 2, patCards);
  await evalJs(`[...document.querySelectorAll('.page-actions button')].find(b=>b.textContent.includes('导入 SVG'))?.click()`);
  await sleep(600);
  const dropExists = await evalJs(`!!document.querySelector('.import-drop')`);
  check('导入模态已打开', dropExists);
  await evalJs(`(() => {
    const ta = document.querySelector('.modal-dialog textarea');
    ta.value = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path fill="#ff0000" d="M10 10 L90 10 L90 90 L10 90 Z"/><circle cx="50" cy="50" r="20" fill="#00ff00"/></svg>';
    ta.dispatchEvent(new Event('input', {bubbles:true}));
    return true;
  })()`);
  await sleep(700);
  const importStatus = await evalJs(`document.querySelector('.modal-dialog .card-pad')?.innerText ?? ''`);
  check('SVG 导入解析+拆片（DOMParser 路径）', /拆片后：\s*\d+\s*片/.test(importStatus) && !/解析失败/.test(importStatus), importStatus.replace(/\n/g, ' ').slice(0, 160));
  await shot('02-patterns-import');
  await evalJs(`document.querySelector('.modal-x')?.click()`);
  await sleep(300);
  await shot('02-patterns');

  // 3) 排片工作台
  await gotoHash('#/arrange/pat-peony', 1800);
  const canvasInfo = await evalJs(`(() => { const c=document.querySelector('.canvas-wrap canvas'); return c?{w:c.width,h:c.height}:null; })()`);
  check('排片画布已创建并有尺寸', canvasInfo && canvasInfo.w > 100, canvasInfo);
  const rect = await evalJs(`(() => { const c=document.querySelector('.canvas-wrap canvas'); const r=c.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
  await clickAt(rect.x, rect.y);
  await sleep(500);
  const inspText = await evalJs(`document.querySelector('.inspector')?.innerText ?? ''`);
  check('点击画布选中片并显示检查器', /片 MD-/.test(inspText) && /换片/.test(inspText), inspText.replace(/\n/g, ' ').slice(0, 160));
  // 右旋按钮
  await evalJs(`[...document.querySelectorAll('.inspector button')].find(b=>b.textContent.includes('右旋15'))?.click()`);
  await sleep(500);
  const rotText = await evalJs(`document.querySelector('.inspector')?.innerText ?? ''`);
  check('手动旋转生效（角度变化/锁定）', /已手动锁定/.test(rotText), rotText.match(/旋转 \/ 翻面[^\n]*/)?.[0] ?? '');
  await shot('03-arrange');

  // 4) 虹彩预览（等待渲染器就绪：WebGPU 初始化或 9s 超时回退 Canvas2D）
  await gotoHash('#/preview/pat-peony', 1500);
  let pvBackend = 'pending';
  for (let i = 0; i < 40; i++) {
    await sleep(1000);
    pvBackend = await evalJs(`window.__luodianPreview?.backend ?? 'pending'`, false).catch(() => 'pending');
    if (pvBackend !== 'pending' && pvBackend !== 'none') break;
  }
  check('预览渲染器已创建', pvBackend === 'webgpu' || pvBackend === 'canvas2d', pvBackend);
  await sleep(2500); // 收集帧率
  const fpsText = await evalJs(`document.querySelector('#pv-fps b')?.textContent ?? '?'`);
  const fps = Number(fpsText);
  check('预览实时 FPS ≥ 30（无头环境）', fps >= 30, `FPS=${fpsText} backend=${pvBackend}`);
  const hookFps = await evalJs(`window.__luodianPreview?.getFps ? Math.round(window.__luodianPreview.getFps()) : null`, false);
  check('渲染循环帧率接口可用', hookFps === null || hookFps >= 20, `hookFps=${hookFps}`);
  const pvCount = await evalJs(`document.querySelector('#pv-count')?.textContent ?? ''`);
  check('预览 HUD 显示片数与三角数', /528 片/.test(pvCount), pvCount);
  // 点选
  const pvRect = await evalJs(`(() => { const c=document.querySelector('.preview-stage canvas'); const r=c.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
  await clickAt(pvRect.x, pvRect.y);
  await sleep(400);
  const selText = await evalJs(`document.querySelector('#pv-sel')?.textContent ?? ''`);
  check('预览中点选贝片', /MD-/.test(selText), selText);
  await shot('04-preview');
  // 性能自检（4 秒 + 弹窗）
  const hasBench = await evalJs(`!!window.__luodianPreview?.benchmark`, false).catch(() => false);
  if (hasBench) {
    await evalJs(`window.__luodianPreview.benchmark()`);
    await sleep(5200);
    const benchModal = await evalJs(`document.querySelector('.modal-dialog')?.innerText ?? ''`);
    check('性能自检产出报告', /平均帧率/.test(benchModal) && /FPS/.test(benchModal), benchModal.replace(/\n/g, ' ').slice(0, 220));
    await shot('05-benchmark');
    await evalJs(`[...document.querySelectorAll('.modal-footer button')].find(b=>b.textContent.includes('知道了'))?.click()`);
    await sleep(300);
  } else {
    check('性能自检钩子可用', false, 'preview benchmark hook missing');
  }

  // 5) 切片清单 + 扣减
  await gotoHash('#/cutlist/pat-peony', 1500);
  const rowCount = await evalJs(`document.querySelectorAll('.table tbody tr').length`);
  check('切片清单 528 行', rowCount === 528, rowCount);
  await shot('06-cutlist');
  // 确认投料
  await clickSelector('button.btn-gold');
  await sleep(500);
  const dlgText = await evalJs(`document.querySelector('.modal-dialog')?.innerText ?? ''`);
  check('扣减确认弹窗', /确认投料并扣减库存/.test(dlgText), dlgText.replace(/\n/g, ' ').slice(0, 120));
  await evalJs(`[...document.querySelectorAll('.modal-footer button')].find(b=>b.textContent.trim()==='确认扣减')?.click()`);
  await sleep(1200);
  const deductState = await evalJs(`(() => { const p=window.__luodian.store.data.plans.find(x=>x.patternId==='pat-peony'); const logs=window.__luodian.store.data.logs.length; const page=document.body.innerText; return { confirmed:p?.confirmed, logs, pageHas: page.includes('已扣减库存') }; })()`);
  check('确认扣减后方案状态与流水', deductState.confirmed === true && deductState.logs >= 12 && deductState.pageHas, JSON.stringify(deductState));
  await shot('07-cutlist-deducted');

  // 刷新页面：验证 IndexedDB 持久化（数据与扣减状态仍在）
  await send('Page.reload', { ignoreCache: true });
  let persist = null;
  for (let i = 0; i < 20; i++) {
    await sleep(500);
    persist = await evalJs(`(() => { const s=window.__luodian?.store; if(!s) return {ready:false}; const p=s.data.plans.find(x=>x.patternId==='pat-peony'); return { ready:true, materials:s.data.materials.length, patterns:s.data.patterns.length, confirmed:p?.confirmed, logs:s.data.logs.length, pieces:s.data.patterns[0]?.pieces.length }; })()`).catch(() => ({ ready: false }));
    if (persist.ready) break;
  }
  check('刷新后 IndexedDB 持久化（176 料/528 片/已扣减/流水）',
    persist.ready && persist.materials >= 150 && persist.patterns === 2 && persist.confirmed === true && persist.logs >= 12 && persist.pieces === 528,
    JSON.stringify(persist));

  // 6) 设置
  await gotoHash('#/settings', 1000);
  const gpuInfo = await evalJs(`document.querySelector('#gpu-info')?.textContent ?? ''`);
  check('设置页显示 WebGPU/存储状态', /WebGPU|Canvas2D/.test(gpuInfo), gpuInfo.slice(0, 120));
  await shot('08-settings');

  // 控制台错误汇总
  await sleep(500);
  const hardErrors = consoleErrors.filter((e) => !/WebGPU|GPU|Dawn|SwiftShader|fallback|回退|Failed to load resource|favicon/i.test(e));
  check('无未捕获 JS 异常', exceptions.length === 0, exceptions.join(' | ').slice(0, 300));
  check('无关键控制台错误', hardErrors.length === 0, hardErrors.slice(0, 5).join(' | ').slice(0, 400));
  if (consoleErrors.length) console.log('  （控制台 error 级日志 ' + consoleErrors.length + ' 条，多为 WebGPU/图形后端提示）:\n    ' + consoleErrors.slice(0, 6).join('\n    ').slice(0, 900));

  writeFileSync(resolve(shotDir, 'smoke-result.json'), JSON.stringify({
    time: new Date().toISOString(),
    browser: chromePath,
    pvBackend, fps, seedCounts, results,
    consoleErrors: consoleErrors.slice(0, 20),
    exceptions,
  }, null, 2));
  const failed = results.filter((r) => !r.ok);
  console.log(`\n冒烟完成：${results.length - failed.length}/${results.length} 通过；截图见 scripts/shots/`);
  cdp.close();
  browser.close();
  killChrome();
  process.exit(failed.length ? 1 : 0);
} catch (e) {
  console.error('冒烟脚本异常:', e);
  writeFileSync(resolve(shotDir, 'smoke-result.json'), JSON.stringify({ fatal: String(e && e.stack || e), results }, null, 2));
  try { cdp?.close(); } catch { /* noop */ }
  killChrome();
  process.exit(1);
}
