// 页面 4：虹彩预览 —— WebGPU 薄膜干涉实时渲染（Canvas2D 兜底）
// 视角轨道/自动摆动、光源方位高度与色温、三种漆底、质量档、
// FPS 实时计量与 4 秒性能自检、Bragg 级次-视角公式曲线图、片点选。
import { h, toast, modal } from '../lib/dom';
import { iconSvg } from '../lib/icons';
import type { PageCtx } from './ctx';
import type { Pattern, Plan, LacquerKind, LightTemp, Quality, Material } from '../types';
import { CATEGORY_META } from '../types';
import { createPreviewRenderer } from '../render/createRenderer';
import type { PreviewRenderer, PreviewScene } from '../render/types';
import { angleSweep, interferenceColor, braggLambdaForOrder, phaseOrderCheck, findPeakNear, DEG } from '../core/optics';

export function mountPreview(root: HTMLElement, ctx: PageCtx, params: string[]): () => void {
  const patterns = ctx.store.data.patterns;
  let pattern: Pattern | undefined = params[0] ? patterns.find((p) => p.id === params[0]) : undefined;
  if (!pattern) pattern = patterns[0];
  if (!pattern) {
    root.append(h('div', { class: 'page' }, h('div', { class: 'card card-pad empty-hint', text: '暂无纹样。' })));
    return () => {};
  }
  const pid = pattern.id;
  const plan: Plan | undefined = ctx.store.getPlan(pid);
  if (!plan) {
    root.append(h('div', { class: 'page' }, h('div', { class: 'card card-pad empty-hint', text: '该纹样尚无排片方案，请先到「自动排片」生成。' })));
    return () => {};
  }

  const settings = ctx.store.data.settings;
  const state = {
    yaw: 0,
    pitch: 68 * DEG,
    dist: 380,
    auto: settings.autoRotate ?? true,
    speed: settings.rotateSpeed ?? 0.35,
    lightAz: settings.lightAzDeg ?? 25,
    lightEl: settings.lightElDeg ?? 58,
    temp: (settings.lightTemp ?? 'd65') as LightTemp,
    lacquer: (settings.baseLacquer ?? 'black') as LacquerKind,
    quality: (settings.quality ?? 'high') as Quality,
    selectedId: null as string | null,
    chartMatId: '',
  };
  const usedMatIds = Array.from(new Set(Object.values(plan.assignments).map((a) => a.materialId)));
  state.chartMatId = usedMatIds[0] ?? ctx.store.data.materials[0]?.id ?? '';

  // ---------- 控件 ----------
  const patternSelect = h('select', {
    class: 'input', style: { width: 'auto', minWidth: '220px' },
    onchange: (e: Event) => { ctx.navigate(`#/preview/${(e.target as HTMLSelectElement).value}`); },
  }, ...patterns.map((p) => h('option', { value: p.id, selected: p.id === pid ? 'selected' : null, text: `${p.name}（${p.pieces.length}片）` })));

  const autoChk = h('input', { type: 'checkbox', checked: state.auto });
  autoChk.addEventListener('change', () => {
    state.auto = autoChk.checked;
    void ctx.store.updateSettings({ autoRotate: autoChk.checked });
  });
  const speedI = h('input', { type: 'range', min: '0.05', max: '1.2', step: '0.05', value: String(state.speed) });
  const speedVal = h('span', { class: 'val', text: `${state.speed.toFixed(2)} rad/s` });
  speedI.addEventListener('input', () => { state.speed = Number(speedI.value); speedVal.textContent = `${state.speed.toFixed(2)} rad/s`; });

  const yawI = h('input', { type: 'range', min: '0', max: '360', step: '1', value: '0' });
  const yawVal = h('span', { class: 'val', text: '0°' });
  yawI.addEventListener('input', () => { state.yaw = Number(yawI.value) * DEG; state.auto = false; autoChk.checked = false; yawVal.textContent = `${yawI.value}°`; });
  const pitchI = h('input', { type: 'range', min: '6', max: '88', step: '1', value: '68' });
  const pitchVal = h('span', { class: 'val', text: '68°' });
  pitchI.addEventListener('input', () => { state.pitch = Number(pitchI.value) * DEG; state.auto = false; autoChk.checked = false; pitchVal.textContent = `${pitchI.value}°`; });

  const azI = h('input', { type: 'range', min: '0', max: '360', step: '1', value: String(state.lightAz) });
  const azVal = h('span', { class: 'val', text: `${state.lightAz}°` });
  azI.addEventListener('input', () => { state.lightAz = Number(azI.value); azVal.textContent = `${azI.value}°`; syncLight(); });
  const elI = h('input', { type: 'range', min: '5', max: '89', step: '1', value: String(state.lightEl) });
  const elVal = h('span', { class: 'val', text: `${state.lightEl}°` });
  elI.addEventListener('input', () => { state.lightEl = Number(elI.value); elVal.textContent = `${elI.value}°`; syncLight(); });

  const tempSeg = h('div', { class: 'seg' },
    ...(['d65', 'warm', 'cool'] as LightTemp[]).map((t) =>
      h('button', { class: state.temp === t ? 'active' : '', onclick: () => { state.temp = t; tempSeg.querySelectorAll('button').forEach((b, i) => b.classList.toggle('active', (['d65', 'warm', 'cool'] as LightTemp[])[i] === t)); syncLight(); void ctx.store.updateSettings({ lightTemp: t }); } },
        t === 'd65' ? 'D65 白光' : t === 'warm' ? '暖光 3000K' : '冷光 6500K')));

  const lacSeg = h('div', { class: 'seg' },
    ...(['black', 'vermilion', 'clear'] as LacquerKind[]).map((k) =>
      h('button', { class: state.lacquer === k ? 'active' : '', onclick: () => { state.lacquer = k; lacSeg.querySelectorAll('button').forEach((b, i) => b.classList.toggle('active', (['black', 'vermilion', 'clear'] as LacquerKind[])[i] === k)); rendererRef.current?.setLacquer(k); void ctx.store.updateSettings({ baseLacquer: k }); } },
        k === 'black' ? '黑漆' : k === 'vermilion' ? '朱漆' : '透明漆')));

  const qualSeg = h('div', { class: 'seg' },
    ...(['high', 'balanced', 'low'] as Quality[]).map((q) =>
      h('button', { class: state.quality === q ? 'active' : '', onclick: () => { state.quality = q; qualSeg.querySelectorAll('button').forEach((b, i) => b.classList.toggle('active', (['high', 'balanced', 'low'] as Quality[])[i] === q)); rendererRef.current?.setQuality(q); void ctx.store.updateSettings({ quality: q }); } },
        q === 'high' ? '高画质' : q === 'balanced' ? '均衡' : '流畅')));

  const chartMat = h('select', { class: 'input' },
    ...usedMatIds.map((id) => {
      const m = ctx.store.data.materials.find((x) => x.id === id);
      return h('option', { value: id, selected: id === state.chartMatId ? 'selected' : null, text: m?.name ?? id });
    }));
  chartMat.addEventListener('change', () => { state.chartMatId = chartMat.value; drawChart(); });
  const chartCanvas = h('canvas', { class: 'phys-chart' });

  const selInfo = h('div', { class: 'keyval' },
    h('span', { class: 'k', text: '选中片' }), h('span', { class: 'v', id: 'pv-sel', text: '未选择（点击画面）' }),
    h('span', { class: 'k', text: '当前等效角 θ' }), h('span', { class: 'v', id: 'pv-theta', text: '—' }),
    h('span', { class: 'k', text: '该料干涉色' }), h('span', { class: 'v', style: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '7px' } }, h('span', { class: 'phys-swatch', id: 'pv-swatch', style: { width: '18px', height: '18px', borderRadius: '5px' } }), h('span', { id: 'pv-hex', text: '—' })),
  );

  const fpsChip = h('span', { class: 'hud-chip fps-good', id: 'pv-fps' }, 'FPS ', h('b', { text: '--' }));
  const msChip = h('span', { class: 'hud-chip', id: 'pv-ms' }, '-- ms');
  const backendChip = h('span', { class: 'hud-chip', id: 'pv-backend', text: '初始化…' });
  const countChip = h('span', { class: 'hud-chip', id: 'pv-count', text: `${pattern.pieces.length} 片` });

  const benchBtn = h('button', { class: 'btn btn-gold btn-sm', id: 'pv-bench', html: `${iconSvg('chart', 15)} 性能自检（4秒）`, onclick: () => void runBenchmark() });

  const panel = h('div', { class: 'preview-panel' },
    h('div', { class: 'card inspector-section' },
      h('div', { class: 'card-title', html: `${iconSvg('preview', 15)} 视角与转动` }),
      h('label', { class: 'check-row' }, autoChk, h('span', { text: '自动转动（方位+俯仰摆动，呈现角度变色）' })),
      h('div', { class: 'field' }, h('label', null, h('span', { text: '转速' }), speedVal), speedI),
      h('div', { class: 'field' }, h('label', null, h('span', { text: '方位角' }), yawVal), yawI),
      h('div', { class: 'field' }, h('label', null, h('span', { text: '俯仰角（越大越俯视）' }), pitchVal), pitchI),
      h('button', {
        class: 'btn btn-sm', style: { width: '100%' },
        onclick: () => { state.yaw = 0; state.pitch = 68 * DEG; yawI.value = '0'; yawVal.textContent = '0°'; pitchI.value = '68'; pitchVal.textContent = '68°'; },
        text: '复位视角（正视 22° 等效角）',
      }),
    ),
    h('div', { class: 'card inspector-section' },
      h('div', { class: 'card-title', html: `${iconSvg('spark', 15)} 光源` }),
      h('div', { class: 'field' }, h('label', null, h('span', { text: '光源方位' }), azVal), azI),
      h('div', { class: 'field' }, h('label', null, h('span', { text: '光源高度' }), elVal), elI),
      h('div', { class: 'field' }, h('label', { text: '色温' }), tempSeg),
    ),
    h('div', { class: 'card inspector-section' },
      h('div', { class: 'card-title', html: `${iconSvg('box', 15)} 漆底` }),
      lacSeg,
      h('div', { class: 'field', style: { marginTop: '12px' } }, h('label', { text: '渲染质量（光谱采样/分辨率）' }), qualSeg),
      benchBtn,
    ),
    h('div', { class: 'card inspector-section' },
      h('div', { class: 'card-title', html: `${iconSvg('chart', 15)} 干涉公式验证` }, h('span', { class: 'hint', text: 'Bragg 级次随视角蓝移' })),
      h('div', { class: 'field' }, chartMat),
      chartCanvas,
      selInfo,
    ),
  );

  const canvas = h('canvas', { style: { touchAction: 'none' } }) as HTMLCanvasElement;
  const stage = h('div', { class: 'preview-stage' }, canvas,
    h('div', { class: 'stage-hud' }, backendChip, fpsChip, msChip, countChip),
    h('div', { class: 'stage-badge' }, h('span', { class: 'badge badge-gold', text: 'WebGPU · 薄膜干涉' })),
    h('div', { class: 'stage-hint', text: '拖拽旋转视角 · 滚轮缩放 · 点击贝片查看该料干涉色' }),
  );

  root.append(h('div', { class: 'page page-full' },
    h('div', { class: 'page-head' },
      h('div', null,
        h('h1', { class: 'page-title', html: `${iconSvg('preview', 22)} 虹彩预览` }),
        h('p', { class: 'page-desc', text: '着色器按传递矩阵计算文石/有机质多层膜的薄膜干涉，CIE 光谱积分显色；视角与光源变化时相位 δ=4πnd·cosθ/λ 改变，峰波长按 Bragg 条件蓝移。528 片合并为单次绘制。' }),
      ),
      h('div', { class: 'page-actions' }, patternSelect,
        h('button', { class: 'btn btn-sm', onclick: () => ctx.navigate(`#/arrange/${pid}`), html: `${iconSvg('arrange', 14)} 返回排片` }),
        h('button', { class: 'btn btn-sm', onclick: () => ctx.navigate(`#/cutlist/${pid}`), html: `${iconSvg('cutlist', 14)} 清单` })),
    ),
    h('div', { class: 'preview-layout' }, stage, panel),
  ));

  // ---------- 渲染器初始化 ----------
  const rendererRef: { current: PreviewRenderer | null } = { current: null };
  const scene: PreviewScene = {
    pattern,
    assignments: plan.assignments,
    materials: ctx.store.data.materials,
    lacquer: state.lacquer,
    lightTemp: state.temp,
    lightAzDeg: state.lightAz,
    lightElDeg: state.lightEl,
    quality: state.quality,
  };
  let disposed = false;
  createPreviewRenderer(canvas, scene).then((r) => {
    if (disposed) { r.dispose(); return; }
    rendererRef.current = r;
    backendChip.textContent = r.backend === 'webgpu' ? 'WebGPU 渲染' : 'Canvas2D 兼容';
    backendChip.className = `hud-chip ${r.backend === 'webgpu' ? 'fps-good' : 'fps-mid'}`;
    const st = r.getStats();
    countChip.textContent = `${st.pieces} 片 · ${st.triangles.toLocaleString()} 三角 · ${st.drawCalls} draw`;
    (window as unknown as Record<string, unknown>).__luodianPreview = {
      backend: r.backend,
      getFps: () => fpsEma,
      benchmark: () => runBenchmark(),
      setView: (yawDeg: number, pitchDeg: number) => {
        state.auto = false;
        autoChk.checked = false;
        state.yaw = yawDeg * DEG;
        state.pitch = Math.max(6, Math.min(88, pitchDeg)) * DEG;
        yawI.value = String(yawDeg); yawVal.textContent = `${yawDeg}°`;
        pitchI.value = String(pitchDeg); pitchVal.textContent = `${pitchDeg}°`;
      },
      setLight: (azDeg: number, elDeg: number) => {
        state.lightAz = azDeg; state.lightEl = elDeg;
        azI.value = String(azDeg); azVal.textContent = `${azDeg}°`;
        elI.value = String(elDeg); elVal.textContent = `${elDeg}°`;
        syncLight();
      },
    };
  });

  function syncLight(): void {
    rendererRef.current?.setLight(state.lightAz, state.lightEl, state.temp);
  }

  // ---------- 画布交互（轨道） ----------
  let drag = false, lastX = 0, lastY = 0, dragMoved = false;
  canvas.addEventListener('pointerdown', (e) => {
    drag = true; dragMoved = false; lastX = e.clientX; lastY = e.clientY;
    state.auto = false; autoChk.checked = false;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - lastX, dy = e.clientY - lastY;
    if (Math.abs(dx) + Math.abs(dy) > 4) dragMoved = true;
    lastX = e.clientX; lastY = e.clientY;
    state.yaw += dx * 0.006;
    state.pitch = Math.max(6 * DEG, Math.min(88 * DEG, state.pitch - dy * 0.006));
    yawI.value = String(((state.yaw / DEG) % 360 + 360) % 360);
    yawVal.textContent = `${yawI.value}°`;
    pitchI.value = String(Math.round(state.pitch / DEG));
    pitchVal.textContent = `${pitchI.value}°`;
  });
  const endDrag = (e: PointerEvent) => { drag = false; try { canvas.releasePointerCapture(e.pointerId); } catch { /* noop */ } };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    state.dist = Math.max(140, Math.min(1100, state.dist * (e.deltaY < 0 ? 0.92 : 1.08)));
  }, { passive: false });
  canvas.addEventListener('click', (e) => {
    if (dragMoved) { dragMoved = false; return; }
    const r = rendererRef.current;
    if (!r) return;
    const id = r.pick(e.clientX, e.clientY);
    state.selectedId = id;
    updateSelInfo();
  });

  // ---------- FPS / 主循环 ----------
  let raf = 0;
  let lastT = performance.now();
  let fpsEma = 60;
  let hudAcc = 0;
  let chartAcc = 0;
  const bench: { active: boolean; until: number; samples: number[] } = { active: false, until: 0, samples: [] };

  function frame(now: number): void {
    if (disposed) return;
    const dt = Math.min(0.05, (now - lastT) / 1000);
    lastT = now;
    const inst = dt > 0 ? 1 / dt : 60;
    fpsEma = fpsEma * 0.92 + inst * 0.08;

    if (state.auto) {
      state.yaw += state.speed * dt;
      state.pitch = (52 + 30 * Math.sin(now / 1000 * 0.32)) * DEG;
      const py = Math.round(state.pitch / DEG);
      pitchI.value = String(py); pitchVal.textContent = `${py}°`;
      const yy = ((Math.round(state.yaw / DEG) % 360) + 360) % 360;
      yawI.value = String(yy); yawVal.textContent = `${yy}°`;
    }

    const r = rendererRef.current;
    if (r) {
      r.setView({ yaw: state.yaw, pitch: state.pitch, dist: state.dist, selectedId: state.selectedId });
      r.render(now / 1000);
    }

    if (bench.active && now < bench.until) bench.samples.push(inst);

    hudAcc += dt;
    if (hudAcc > 0.25) {
      hudAcc = 0;
      const fps = Math.round(fpsEma);
      const chip = fpsChip.querySelector('b')!;
      chip.textContent = String(fps);
      fpsChip.className = `hud-chip ${fps >= 50 ? 'fps-good' : fps >= 30 ? 'fps-mid' : 'fps-bad'}`;
      msChip.textContent = `${(1000 / Math.max(1, fpsEma)).toFixed(1)} ms`;
      updateSelInfo();
    }
    chartAcc += dt;
    if (chartAcc > 0.4) { chartAcc = 0; drawChart(); }
    raf = requestAnimationFrame(frame);
  }
  raf = requestAnimationFrame(frame);

  function currentThetaDeg(): number {
    // 与着色器一致：N=+Z，H=normalize(V+L)
    const eye = { yaw: state.yaw, pitch: state.pitch, dist: state.dist, target: [0, 0, 0] as [number, number, number] };
    const cp = Math.cos(eye.pitch);
    const V = [cp * Math.sin(eye.yaw), -cp * Math.cos(eye.yaw), Math.sin(eye.pitch)];
    const az = state.lightAz * DEG, el = state.lightEl * DEG;
    const L = [Math.cos(el) * Math.sin(az), -Math.cos(el) * Math.cos(az), Math.sin(el)];
    let hx = V[0] + L[0], hy = V[1] + L[1], hz = V[2] + L[2];
    const hl = Math.hypot(hx, hy, hz) || 1;
    return Math.acos(Math.max(0.02, Math.min(1, hz / hl))) / DEG;
  }

  function updateSelInfo(): void {
    const theta = currentThetaDeg();
    const thetaEl = document.getElementById('pv-theta');
    if (thetaEl) thetaEl.textContent = `${theta.toFixed(1)}°`;
    const selEl = document.getElementById('pv-sel');
    const hexEl = document.getElementById('pv-hex');
    const swEl = document.getElementById('pv-swatch') as HTMLElement | null;
    if (!state.selectedId) {
      if (selEl) selEl.textContent = '未选择（点击画面）';
      if (hexEl) hexEl.textContent = '—';
      if (swEl) swEl.style.background = 'transparent';
      return;
    }
    const piece = pattern!.pieces.find((p) => p.id === state.selectedId);
    const a = plan!.assignments[state.selectedId];
    const mat = ctx.store.data.materials.find((m) => m.id === a?.materialId);
    if (selEl && piece) selEl.textContent = `${piece.code} · ${piece.region}`;
    if (mat && hexEl && swEl) {
      const r = interferenceColor(mat, theta, a?.flip ?? false, state.temp);
      hexEl.textContent = `${mat.name} ${r.hex}`;
      swEl.style.background = r.hex;
    }
  }

  // ---------- 公式曲线图 ----------
  function drawChart(): void {
    const cv = chartCanvas;
    const wrapW = cv.clientWidth || 300;
    const wrapH = cv.clientHeight || 150;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (cv.width !== Math.round(wrapW * dpr)) { cv.width = Math.round(wrapW * dpr); cv.height = Math.round(wrapH * dpr); }
    const g = cv.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, wrapW, wrapH);
    const mat: Material | undefined = ctx.store.data.materials.find((m) => m.id === state.chartMatId);
    if (!mat) return;
    const thetaNow = currentThetaDeg();

    const padL = 34, padR = 10, padT = 10, padB = 46;
    const plotW = wrapW - padL - padR;
    const plotH = wrapH - padT - padB;
    const xOf = (th: number) => padL + (th / 70) * plotW;
    const lamMin = 380, lamMax = 780;
    const yOf = (lam: number) => padT + (1 - (lam - lamMin) / (lamMax - lamMin)) * plotH;

    // 网格 + 轴
    g.strokeStyle = 'rgba(216,178,106,0.12)';
    g.fillStyle = 'rgba(169,156,136,0.85)';
    g.font = '9px sans-serif';
    g.lineWidth = 1;
    for (let lam = 400; lam <= 700; lam += 100) {
      const y = yOf(lam);
      g.beginPath(); g.moveTo(padL, y); g.lineTo(wrapW - padR, y); g.stroke();
      g.fillText(`${lam}`, 4, y + 3);
    }
    for (let th = 0; th <= 70; th += 10) {
      const x = xOf(th);
      g.beginPath(); g.moveTo(x, padT); g.lineTo(x, padT + plotH); g.stroke();
      g.fillText(`${th}°`, x - 7, wrapH - 30);
    }
    g.fillText('λ nm', 4, padT + 6);

    // 固定级次 Bragg 预测曲线
    const chk0 = phaseOrderCheck(mat, 0);
    const order = chk0?.order ?? 2;
    g.strokeStyle = '#d8b26a';
    g.lineWidth = 2;
    g.beginPath();
    for (let th = 0; th <= 70; th += 2) {
      const lam = braggLambdaForOrder(mat, th, order);
      const x = xOf(th), y = yOf(Math.max(lamMin, Math.min(lamMax, lam)));
      if (th === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.stroke();

    // 实测近峰点
    g.fillStyle = '#5fb89a';
    for (let th = 0; th <= 60; th += 10) {
      const pred = braggLambdaForOrder(mat, th, order);
      const r = interferenceColor(mat, th);
      const pk = findPeakNear(r, pred, 30);
      if (pk.lambdaNm >= lamMin && pk.lambdaNm <= lamMax) {
        g.beginPath(); g.arc(xOf(th), yOf(pk.lambdaNm), 2.6, 0, Math.PI * 2); g.fill();
      }
    }

    // 当前 θ  marker
    const mx = xOf(Math.min(70, thetaNow));
    g.strokeStyle = 'rgba(255,255,255,0.7)';
    g.setLineDash([3, 3]);
    g.beginPath(); g.moveTo(mx, padT); g.lineTo(mx, padT + plotH); g.stroke();
    g.setLineDash([]);

    // 外观色条（0→70° 实际干涉 hex）
    const stripY = wrapH - 22;
    const sweep = angleSweep(mat, 70, 2);
    const grad = g.createLinearGradient(padL, 0, wrapW - padR, 0);
    sweep.forEach((s, i) => grad.addColorStop(i / (sweep.length - 1), s.hex));
    g.fillStyle = grad;
    g.fillRect(padL, stripY, plotW, 12);
    g.strokeStyle = 'rgba(255,255,255,0.25)';
    g.strokeRect(padL, stripY, plotW, 12);
    g.fillStyle = 'rgba(169,156,136,0.9)';
    g.fillText('外观色随视角', padL, stripY - 3);
    g.fillStyle = '#f0d49a';
    g.fillText(`m=${order}`, wrapW - padR - 24, padT + 12);
  }
  drawChart();

  // ---------- 性能自检 ----------
  async function runBenchmark(): Promise<void> {
    const btn = document.getElementById('pv-bench') as HTMLButtonElement | null;
    if (btn) { btn.disabled = true; btn.textContent = '自检中…'; }
    toast('性能自检：强制自动转动 4 秒，统计实时帧率', 'info', 2500);
    bench.active = true;
    bench.until = performance.now() + 4000;
    bench.samples = [];
    state.auto = true; autoChk.checked = true;
    await new Promise((res) => setTimeout(res, 4300));
    bench.active = false;
    const s = bench.samples.length ? bench.samples : [fpsEma];
    const avg = s.reduce((a, b) => a + b, 0) / s.length;
    const sorted = [...s].sort((a, b) => a - b);
    const p1 = sorted[Math.floor(sorted.length * 0.01)] ?? sorted[0];
    const backend = rendererRef.current?.backend ?? 'init';
    const st = rendererRef.current?.getStats();
    const pass30 = avg >= 30 && p1 >= 20;
    const mdl = modal({
      title: '性能自检结果',
      width: 480,
      body: h('div', null,
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' } },
          benchStat('渲染后端', backend === 'webgpu' ? 'WebGPU' : 'Canvas2D'),
          benchStat('场景规模', `${st?.pieces ?? pattern!.pieces.length} 片 / ${(st?.triangles ?? 0).toLocaleString()} 三角形`),
          benchStat('平均帧率', `${avg.toFixed(1)} FPS`, avg >= 30 ? 'var(--ok)' : 'var(--err)'),
          benchStat('1% 低帧', `${p1.toFixed(1)} FPS`, p1 >= 30 ? 'var(--ok)' : 'var(--warn)'),
        ),
        h('p', { class: 'confirm-msg', style: { marginTop: '14px' }, text: pass30 ? '✓ 满足「三百片实时转动不低于 30 帧」的目标。' : '当前环境帧率偏低：可在设置/面板切换「均衡/流畅」画质、关闭其他 GPU 占用程序，或在支持 WebGPU 的独显浏览器中运行。' }),
      ),
      footer: [h('button', { class: 'btn btn-primary', onclick: () => mdl.close() }, '知道了')],
    });
    if (btn) { btn.disabled = false; btn.innerHTML = `${iconSvg('chart', 15)} 性能自检（4秒）`; }
  }
  function benchStat(k: string, v: string, color?: string): HTMLElement {
    return h('div', { style: { background: 'rgba(255,255,255,.03)', border: '1px solid var(--line)', borderRadius: '9px', padding: '10px 12px' } },
      h('div', { style: { fontSize: '11.5px', color: 'var(--text-faint)' }, text: k }),
      h('div', { style: { fontSize: '17px', fontWeight: 700, color: color ?? 'var(--pearl)', marginTop: '2px' }, text: v }));
  }

  // ---------- 清理 ----------
  const cleanup = () => {
    disposed = true;
    cancelAnimationFrame(raf);
    rendererRef.current?.dispose();
  };
  return cleanup;
}
