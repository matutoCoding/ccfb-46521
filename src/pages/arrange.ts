// 页面 3：自动排片工作台
// 2D 纹样画布（缩放/平移/点选）+ 排片参数 + 统计与违约 + 单片手动操作
import { h, toast } from '../lib/dom';
import { iconSvg } from '../lib/icons';
import type { PageCtx } from './ctx';
import type { Pattern, Plan, ArrangeConfig, Assignment, Material } from '../types';
import { CATEGORY_META, DEFAULT_ARRANGE_CONFIG } from '../types';
import {
  runArrangement,
  computeStats,
  getGraph,
  manualSwap,
  rotatePiece,
  flipPiece,
  setPieceLock,
} from '../core/arrange';
import { transformPolygon, pointInPolygon, type P } from '../core/geometry';
import { interferenceColor, deltaE76, materialSignatureLab } from '../core/optics';

interface ViewTransform { scale: number; ox: number; oy: number }

/** 把画布像素点反变换到某片的 canonical 多边形坐标做命中 */
function hitPiece(pattern: Pattern, plan: Plan, mx: number, my: number): string | null {
  for (let i = pattern.pieces.length - 1; i >= 0; i--) {
    const p = pattern.pieces[i];
    const a = plan.assignments[p.id];
    const rot = a?.rotation ?? 0;
    const flip = a?.flip ?? false;
    let dx = mx - p.centroid.x;
    let dy = my - p.centroid.y;
    if (flip) dx = -dx;
    const cs = Math.cos(-rot), sn = Math.sin(-rot);
    const lx = dx * cs - dy * sn;
    const ly = dx * sn + dy * cs;
    if (pointInPolygon({ x: p.centroid.x + lx, y: p.centroid.y + ly }, p.polygon)) return p.id;
  }
  return null;
}

export function mountArrange(root: HTMLElement, ctx: PageCtx, params: string[]): () => void {
  const allPatterns = () => ctx.store.data.patterns;
  let pattern: Pattern | undefined = params[0] ? allPatterns().find((p) => p.id === params[0]) : undefined;
  if (!pattern) pattern = allPatterns()[0];
  if (!pattern) {
    root.append(h('div', { class: 'page' }, h('div', { class: 'card card-pad empty-hint', text: '暂无纹样，请先到「纹样」页导入或恢复内置数据。' })));
    return () => {};
  }
  const pid = pattern.id;

  let cfg: ArrangeConfig = {
    ...DEFAULT_ARRANGE_CONFIG,
    deltaECap: ctx.store.data.settings.deltaECap ?? DEFAULT_ARRANGE_CONFIG.deltaECap,
    refAngleDeg: ctx.store.data.settings.refAngleDeg ?? DEFAULT_ARRANGE_CONFIG.refAngleDeg,
  };

  let plan: Plan | undefined = ctx.store.getPlan(pid);
  if (!plan) {
    const res = runArrangement(pattern, ctx.store.data.materials, cfg);
    plan = {
      id: `plan-${pid}`,
      patternId: pid,
      name: `${pattern.name} · 排片方案`,
      assignments: res.assignments,
      config: cfg,
      stats: res.stats,
      confirmed: false,
      updatedAt: Date.now(),
    };
    void ctx.store.savePlan(plan);
  }
  cfg = { ...plan.config };

  let selectedId: string | null = null;
  let hoverId: string | null = null;
  const view: ViewTransform = { scale: 0, ox: 0, oy: 0 };
  let showIds = ctx.store.data.settings.showIds ?? false;
  const cleanups: Array<() => void> = [];
  let violationEdges: Array<{ a: string; b: string; de: number }> = [];

  const matById = () => new Map<string, Material>(ctx.store.data.materials.map((m) => [m.id, m]));

  async function persist(): Promise<void> {
    plan!.config = cfg;
    plan!.stats = computeStats(pattern!, plan!.assignments, ctx.store.data.materials, cfg);
    await ctx.store.savePlan(plan!);
  }

  function runAuto(ignoreLocks: boolean): void {
    const res = runArrangement(pattern!, ctx.store.data.materials, cfg, ignoreLocks ? undefined : plan!.assignments);
    plan!.assignments = res.assignments;
    plan!.stats = res.stats;
    plan!.config = cfg;
    void ctx.store.savePlan(plan!);
    toast(`自动排片完成：${res.stats.assigned} 片，色差违约 ${res.stats.capViolations} 条`, res.stats.capViolations > 0 ? 'warn' : 'success');
    refreshInspector();
    redraw();
  }

  // ---------- 画布绘制 ----------
  function draw(canvas: HTMLCanvasElement): void {
    const wrap = canvas.parentElement!;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = wrap.clientWidth || 800;
    const ch = wrap.clientHeight || 600;
    if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
      canvas.width = Math.round(cw * dpr);
      canvas.height = Math.round(ch * dpr);
    }
    const g = canvas.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#0d0a08';
    g.fillRect(0, 0, cw, ch);

    if (view.scale === 0) {
      view.scale = Math.min(cw / (pattern!.widthMm + 30), ch / (pattern!.heightMm + 30));
      view.ox = cw / 2 - (pattern!.widthMm * view.scale) / 2;
      view.oy = ch / 2 - (pattern!.heightMm * view.scale) / 2;
    }
    const toX = (x: number) => x * view.scale + view.ox;
    const toY = (y: number) => y * view.scale + view.oy;

    const mats = matById();
    const sigLab = new Map<string, [number, number, number]>();
    for (const m of ctx.store.data.materials) sigLab.set(m.id, materialSignatureLab(m, cfg.refAngleDeg));

    const graph = getGraph(pattern!);
    const violPieces = new Set<string>();
    violationEdges = [];
    const counted = new Set<string>();
    for (const [pid2, edges] of graph.neighbors) {
      for (const e of edges) {
        const key = pid2 < e.otherId ? `${pid2}|${e.otherId}` : `${e.otherId}|${pid2}`;
        if (counted.has(key)) continue;
        counted.add(key);
        const a = plan!.assignments[pid2];
        const b = plan!.assignments[e.otherId];
        if (!a || !b) continue;
        const la = sigLab.get(a.materialId);
        const lb = sigLab.get(b.materialId);
        if (!la || !lb) continue;
        const de = deltaE76(la, lb);
        if (de > cfg.deltaECap) {
          violationEdges.push({ a: pid2, b: e.otherId, de });
          violPieces.add(pid2);
          violPieces.add(e.otherId);
        }
      }
    }
    violationEdges.sort((x, y) => y.de - x.de);

    for (const p of pattern!.pieces) {
      const a = plan!.assignments[p.id];
      const poly = transformPolygon(p.polygon, p.centroid, a?.rotation ?? 0, a?.flip ?? false);
      const mat = a ? mats.get(a.materialId) : undefined;
      const hex = mat ? interferenceColor(mat, cfg.refAngleDeg, a?.flip ?? false, 'd65').hex : '#555';

      g.beginPath();
      poly.forEach((q, i) => {
        const sx = toX(q.x), sy = toY(q.y);
        if (i === 0) g.moveTo(sx, sy); else g.lineTo(sx, sy);
      });
      g.closePath();
      g.fillStyle = hex;
      g.fill();

      if (violPieces.has(p.id)) {
        g.strokeStyle = 'rgba(224,91,75,0.95)';
        g.lineWidth = p.id === selectedId ? 2.6 : 1.7;
      } else if (p.id === selectedId) {
        g.strokeStyle = '#ffd27a';
        g.lineWidth = 2.6;
      } else if (p.id === hoverId) {
        g.strokeStyle = 'rgba(255,255,255,0.9)';
        g.lineWidth = 1.5;
      } else {
        g.strokeStyle = 'rgba(0,0,0,0.6)';
        g.lineWidth = 0.6;
      }
      g.stroke();

      if (p.id === selectedId || showIds) {
        const ang = p.flowAngle + (a?.rotation ?? 0);
        const len = Math.max(p.bbox.w, p.bbox.h) * 0.9;
        const cx = toX(p.centroid.x), cy = toY(p.centroid.y);
        g.beginPath();
        g.moveTo(cx - Math.cos(ang) * len * view.scale * 0.5, cy - Math.sin(ang) * len * view.scale * 0.5);
        g.lineTo(cx + Math.cos(ang) * len * view.scale * 0.5, cy + Math.sin(ang) * len * view.scale * 0.5);
        g.strokeStyle = p.id === selectedId ? 'rgba(255,255,255,0.8)' : 'rgba(255,255,255,0.28)';
        g.lineWidth = 1;
        g.stroke();
      }

      if (showIds && view.scale > 2.2) {
        g.font = '9px ui-monospace, monospace';
        g.fillStyle = 'rgba(0,0,0,0.8)';
        g.fillText(p.code.replace('MD-', '').replace('CL-', ''), toX(p.centroid.x) + 3, toY(p.centroid.y) - 3);
      }
    }
  }

  function redraw(): void {
    const c = canvasRef.current;
    if (c) draw(c);
    const hud = root.querySelector('#arrange-cap-hud');
    if (hud) hud.textContent = `上限 ΔE ${cfg.deltaECap}`;
  }

  // ---------- 右侧检查器 ----------
  const inspectorHost = h('div', { class: 'inspector' });
  const canvasRef: { current: HTMLCanvasElement | null } = { current: null };

  function statCell(k: string, v: string, color?: string): HTMLElement {
    return h('div', { style: { background: 'rgba(255,255,255,.03)', border: '1px solid var(--line)', borderRadius: '8px', padding: '8px 10px' } },
      h('div', { style: { color: 'var(--text-faint)', fontSize: '11px' }, text: k }),
      h('div', { style: { fontSize: '17px', fontWeight: 700, color: color ?? 'var(--pearl)', fontVariantNumeric: 'tabular-nums' }, text: v }));
  }

  function prevPiece(dir: number): string | null {
    const ids = pattern!.pieces.map((p) => p.id);
    const i = selectedId ? ids.indexOf(selectedId) : -1;
    return ids[(i + dir + ids.length) % ids.length];
  }

  function refreshInspector(): void {
    const p = pattern!;
    const plan0 = plan!;
    const mats = matById();
    inspectorHost.innerHTML = '';

    const capVal = h('span', { class: 'val', text: `ΔE ≤ ${cfg.deltaECap}` });
    const capI = h('input', { type: 'range', min: '2', max: '20', step: '1', value: cfg.deltaECap });
    capI.addEventListener('input', () => { cfg.deltaECap = Number(capI.value); capVal.textContent = `ΔE ≤ ${cfg.deltaECap}`; redraw(); });
    const angVal = h('span', { class: 'val', text: `${cfg.refAngleDeg}°` });
    const angI = h('input', { type: 'range', min: '0', max: '60', step: '1', value: cfg.refAngleDeg });
    angI.addEventListener('input', () => { cfg.refAngleDeg = Number(angI.value); angVal.textContent = `${cfg.refAngleDeg}°`; redraw(); });
    const texVal = h('span', { class: 'val', text: cfg.textureWeight.toFixed(1) });
    const texI = h('input', { type: 'range', min: '0', max: '2', step: '0.1', value: cfg.textureWeight });
    texI.addEventListener('input', () => { cfg.textureWeight = Number(texI.value); texVal.textContent = cfg.textureWeight.toFixed(1); });

    inspectorHost.append(h('div', { class: 'card inspector-section' },
      h('div', { class: 'card-title', html: `${iconSvg('settings', 15)} 排片参数` }),
      h('div', { class: 'field' }, h('label', null, h('span', { text: '相邻片色差上限' }), capVal), capI),
      h('div', { class: 'field' }, h('label', null, h('span', { text: '配色参考视角' }), angVal), angI),
      h('div', { class: 'field' }, h('label', null, h('span', { text: '纹理走向权重' }), texVal), texI),
      h('div', { class: 'btn-grid-2' },
        h('button', { class: 'btn btn-primary btn-sm', onclick: () => runAuto(false), html: `${iconSvg('arrange', 14)} 自动排片` }),
        h('button', {
          class: 'btn btn-sm',
          onclick: () => {
            if (window.confirm('忽略所有手动锁定，全部重新分配？')) runAuto(true);
          },
          html: `${iconSvg('refresh', 14)} 全部重排`,
        }),
      ),
    ));

    const st = plan0.stats ?? computeStats(p, plan0.assignments, ctx.store.data.materials, cfg);
    const statGrid = h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' } },
      statCell('已分配', `${st.assigned}/${st.pieceCount}`),
      statCell('平均目标 ΔE', st.avgMatchDE.toFixed(1)),
      statCell('最大相邻 ΔE', st.maxAdjDE.toFixed(1), st.maxAdjDE > cfg.deltaECap ? 'var(--err)' : 'var(--jade)'),
      statCell('违约边', String(st.capViolations), st.capViolations > 0 ? 'var(--err)' : 'var(--ok)'),
    );
    const violBox = h('div', { class: 'violation-list', style: { marginTop: '10px' } });
    if (violationEdges.length) {
      for (const v of violationEdges.slice(0, 12)) {
        const pa = p.pieces.find((x) => x.id === v.a);
        const pb = p.pieces.find((x) => x.id === v.b);
        violBox.append(h('div', {
          class: 'violation-item',
          onclick: () => { selectedId = v.a; refreshInspector(); redraw(); },
        }, h('span', { text: `${pa?.code ?? v.a} ↔ ${pb?.code ?? v.b}` }), h('b', { text: `ΔE ${v.de.toFixed(1)}` })));
      }
    } else {
      violBox.append(h('div', { style: { color: 'var(--ok)', fontSize: '12px', padding: '4px 2px' }, text: '✓ 所有相邻片色差均在上限内' }));
    }
    inspectorHost.append(h('div', { class: 'card inspector-section' },
      h('div', { class: 'card-title', html: `${iconSvg('chart', 15)} 排片结果` }),
      statGrid,
      h('div', { style: { marginTop: '10px', fontSize: '12px', color: 'var(--text-dim)', lineHeight: 1.7 }, text: `邻接关系 ${st.adjacencyEdges} 条 · 用料 ${Object.keys(st.materialUsage).length} 种 · 净面积 ${(st.totalNetAreaMm2 / 100).toFixed(1)} cm²` }),
      h('div', { style: { marginTop: '8px', fontSize: '12px', color: 'var(--text-dim)' }, text: '超差邻边（点击定位）' }),
      violBox,
      h('button', {
        class: 'btn btn-sm', style: { width: '100%', marginTop: '10px' },
        onclick: () => { showIds = !showIds; void ctx.store.updateSettings({ showIds }); redraw(); },
        html: showIds ? `${iconSvg('grid', 14)} 隐藏编号/纹理线` : `${iconSvg('grid', 14)} 显示编号/纹理线`,
      }),
    ));

    const sel = selectedId ? p.pieces.find((x) => x.id === selectedId) : null;
    const selCard = h('div', { class: 'card inspector-section' });
    if (!sel) {
      selCard.append(h('div', { class: 'empty-hint', html: `${iconSvg('search', 26)}<br/>点击画布中的贝片进行<br/>换片 / 旋转 / 翻面` }));
    } else {
      const a: Assignment = plan0.assignments[sel.id] ?? { materialId: ctx.store.data.materials[0]?.id ?? '', rotation: 0, flip: false, locked: false, matchDE: 0 };
      const mat = mats.get(a.materialId);
      const refHex = mat ? interferenceColor(mat, cfg.refAngleDeg, a.flip, 'd65').hex : '#888';
      const rotDeg = Math.round(((a.rotation * 180) / Math.PI + 360) % 360);

      const matSelect = h('select', { class: 'input' },
        h('option', { value: '', text: '选择贝料换片…' }),
        ...(['abalone', 'luminous', 'pearl'] as const).map((cat) =>
          h('optgroup', { label: CATEGORY_META[cat].label },
            ...ctx.store.data.materials.filter((m) => m.category === cat).map((m) =>
              h('option', { value: m.id, selected: a.materialId === m.id ? 'selected' : null, text: `${m.name}（${Math.round((m.thicknessMm * 1e6) / m.layers)}nm）` })))));
      matSelect.addEventListener('change', async () => {
        if (!matSelect.value) return;
        manualSwap(p, plan0.assignments, sel.id, matSelect.value, ctx.store.data.materials, cfg);
        await persist();
        refreshInspector(); redraw();
        toast(`已换为「${mats.get(matSelect.value)?.name}」`, 'success');
      });

      const rotateBy = async (delta: number) => { rotatePiece(plan0.assignments, sel.id, delta); await persist(); refreshInspector(); redraw(); };
      const flip = async () => { flipPiece(plan0.assignments, sel.id); await persist(); refreshInspector(); redraw(); };
      const toggleLock = async () => { setPieceLock(plan0.assignments, sel.id, !a.locked); await persist(); refreshInspector(); redraw(); };

      selCard.append(
        h('div', { class: 'card-title', style: { justifyContent: 'space-between' } },
          h('span', { html: `${iconSvg('cutlist', 15)} 片 ${sel.code}` }),
          h('span', { class: `badge ${a.locked ? 'badge-gold' : 'badge-dim'}`, text: a.locked ? '已手动锁定' : '自动分配' }),
        ),
        h('div', { class: 'piece-info-row' }, h('span', { class: 'k', text: '部位' }), h('span', { class: 'v', text: sel.region })),
        h('div', { class: 'piece-info-row' }, h('span', { class: 'k', text: '尺寸' }), h('span', { class: 'v', text: `${sel.bbox.w.toFixed(1)} × ${sel.bbox.h.toFixed(1)} mm` })),
        h('div', { class: 'piece-info-row' }, h('span', { class: 'k', text: '面积' }), h('span', { class: 'v', text: `${sel.areaMm2.toFixed(1)} mm²` })),
        h('div', { class: 'piece-info-row' }, h('span', { class: 'k', text: '目标色' }), h('span', { class: 'v', style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, h('span', { class: 'swatch', style: { background: sel.targetColor } }), sel.targetColor)),
        h('div', { class: 'piece-info-row' }, h('span', { class: 'k', text: '旋转 / 翻面' }), h('span', { class: 'v', text: `${rotDeg}° · ${a.flip ? '反面' : '正面'}` })),
        h('div', { class: 'swatch-row' },
          h('div', { class: 'swatch-big', style: { background: refHex } }),
          h('div', { class: 'swatch-meta', html: mat ? `${mat.name}<br/>${mat.thicknessMm.toFixed(3)}mm / ${mat.layers}层 · ΔE ${a.matchDE.toFixed(1)}` : '未分配' })),
        h('div', { class: 'field', style: { marginTop: '10px' } }, h('label', { text: '换片（按料号）' }), matSelect),
        h('div', { class: 'btn-grid-2', style: { marginTop: '4px' } },
          h('button', { class: 'btn btn-sm', onclick: () => void rotateBy(-Math.PI / 12), html: `${iconSvg('rotate', 14)} 左旋15°` }),
          h('button', { class: 'btn btn-sm', onclick: () => void rotateBy(Math.PI / 12), html: `${iconSvg('rotate', 14)} 右旋15°` }),
          h('button', { class: 'btn btn-sm', onclick: () => void rotateBy(Math.PI / 2), html: `${iconSvg('rotate', 14)} 旋转90°` }),
          h('button', { class: `btn btn-sm ${a.flip ? 'btn-gold' : ''}`, onclick: () => void flip(), html: `${iconSvg('flip', 14)} ${a.flip ? '翻回正面' : '翻面'}` }),
        ),
        h('button', { class: 'btn btn-sm', style: { width: '100%', marginTop: '8px' }, onclick: () => void toggleLock(), html: a.locked ? `${iconSvg('unlock', 14)} 解除锁定（重排可覆盖）` : `${iconSvg('lock', 14)} 锁定本片（重排保留）` }),
        h('div', { style: { display: 'flex', gap: '8px', marginTop: '8px' } },
          h('button', { class: 'btn btn-sm btn-ghost', style: { flex: 1 }, onclick: () => { selectedId = prevPiece(-1); refreshInspector(); redraw(); }, text: '← 上一片' }),
          h('button', { class: 'btn btn-sm btn-ghost', style: { flex: 1 }, onclick: () => { selectedId = prevPiece(1); refreshInspector(); redraw(); }, text: '下一片 →' }),
        ),
      );
    }
    inspectorHost.append(selCard);
  }

  // ---------- 骨架 ----------
  const patternSelect = h('select', {
    class: 'input', style: { width: 'auto', minWidth: '220px' },
    onchange: (e: Event) => { ctx.navigate(`#/arrange/${(e.target as HTMLSelectElement).value}`); },
  }, ...allPatterns().map((p) => h('option', { value: p.id, selected: p.id === pid ? 'selected' : null, text: `${p.name}（${p.pieces.length}片）` })));

  const canvas = h('canvas') as HTMLCanvasElement;
  canvasRef.current = canvas;
  const wrap = h('div', { class: 'canvas-wrap' }, canvas,
    h('div', { class: 'canvas-hud' },
      h('span', { class: 'hud-chip' }, '纹样 ', h('b', { text: pattern.name })),
      h('span', { class: 'hud-chip' }, '片数 ', h('b', { text: String(pattern.pieces.length) })),
      h('span', { class: 'hud-chip', id: 'arrange-cap-hud', text: `上限 ΔE ${cfg.deltaECap}` }),
    ),
    h('div', { class: 'canvas-legend' },
      h('div', null, h('span', { class: 'legend-dot', style: { background: '#d8b26a' } }), '选中片'),
      h('div', null, h('span', { class: 'legend-dot', style: { background: '#e05b4b' } }), '色差超上限'),
      h('div', null, h('span', { class: 'legend-dot', style: { background: 'rgba(255,255,255,.5)' } }), '纹理走向'),
      h('div', { style: { marginTop: '4px', color: 'var(--text-faint)' }, text: '滚轮缩放 · 拖拽平移 · 点击选片' }),
    ),
  );

  const toolbar = h('div', { class: 'canvas-toolbar' },
    h('button', {
      class: 'btn btn-sm', onclick: () => {
        view.scale = 0; redraw();
      }, html: `${iconSvg('zoom', 14)} 适配`,
    }),
    h('button', { class: 'btn btn-sm', onclick: () => { view.scale = Math.min(12, view.scale * 1.2); redraw(); }, text: '＋' }),
    h('button', { class: 'btn btn-sm', onclick: () => { view.scale = Math.max(0.4, view.scale / 1.2); redraw(); }, text: '－' }),
    h('span', { style: { flex: 1 } }),
    h('button', { class: 'btn btn-sm btn-gold', onclick: () => ctx.navigate(`#/preview/${pid}`), html: `${iconSvg('preview', 14)} 去虹彩预览` }),
    h('button', { class: 'btn btn-sm', onclick: () => ctx.navigate(`#/cutlist/${pid}`), html: `${iconSvg('cutlist', 14)} 切片清单` }),
  );

  root.append(h('div', { class: 'page page-full' },
    h('div', { class: 'page-head' },
      h('div', null,
        h('h1', { class: 'page-title', html: `${iconSvg('arrange', 22)} 自动排片` }),
        h('p', { class: 'page-desc', text: '按纹样目标色与相邻色差上限选片，兼顾纹理走向与库存；可手动换片、旋转 15°/90°、翻面，手动片会被锁定保留。红色描边为超差邻边。' }),
      ),
      h('div', { class: 'page-actions' }, patternSelect),
    ),
    h('div', { class: 'arrange-layout' },
      h('div', { class: 'card arrange-canvas-card' }, toolbar, wrap),
      inspectorHost,
    ),
  ));

  // ---------- 画布事件（仅绑定一次） ----------
  let dragging = false;
  let moved = false;
  let startX = 0, startY = 0;
  let origOx = 0, origOy = 0;
  let downHit: string | null = null;

  const eventPos = (e: PointerEvent | WheelEvent) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onDown = (e: PointerEvent) => {
    if (e.button === 2) return;
    const { x, y } = eventPos(e);
    const mx = (x - view.ox) / view.scale;
    const my = (y - view.oy) / view.scale;
    downHit = hitPiece(pattern, plan!, mx, my);
    dragging = true; moved = false;
    startX = x; startY = y; origOx = view.ox; origOy = view.oy;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* noop */ }
  };
  const onMove = (e: PointerEvent) => {
    const { x, y } = eventPos(e);
    if (dragging) {
      if (Math.hypot(x - startX, y - startY) > 5) moved = true;
      if (moved) { view.ox = origOx + (x - startX); view.oy = origOy + (y - startY); draw(canvas); }
    } else {
      const mx = (x - view.ox) / view.scale;
      const my = (y - view.oy) / view.scale;
      const h = hitPiece(pattern, plan!, mx, my);
      if (h !== hoverId) { hoverId = h; draw(canvas); canvas.style.cursor = h ? 'pointer' : 'grab'; }
    }
  };
  const onUp = (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    if (!moved) {
      const { x, y } = eventPos(e);
      const mx = (x - view.ox) / view.scale;
      const my = (y - view.oy) / view.scale;
      selectedId = hitPiece(pattern, plan!, mx, my) ?? downHit;
      refreshInspector();
      draw(canvas);
    }
    try { canvas.releasePointerCapture(e.pointerId); } catch { /* noop */ }
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const { x, y } = eventPos(e);
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    const newScale = Math.max(0.4, Math.min(12, view.scale * factor));
    const mmX = (x - view.ox) / view.scale;
    const mmY = (y - view.oy) / view.scale;
    view.scale = newScale;
    view.ox = x - mmX * newScale;
    view.oy = y - mmY * newScale;
    draw(canvas);
  };
  const onCtx = (e: Event) => e.preventDefault();
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', onCtx);
  cleanups.push(() => {
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerup', onUp);
    canvas.removeEventListener('pointercancel', onUp);
    canvas.removeEventListener('wheel', onWheel);
    canvas.removeEventListener('contextmenu', onCtx);
  });

  // 键盘
  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
    if (!selectedId || !plan) return;
    if (e.key === 'r' || e.key === 'R') { rotatePiece(plan.assignments, selectedId, Math.PI / 12); void persist().then(() => { refreshInspector(); redraw(); }); }
    if (e.key === 'f' || e.key === 'F') { flipPiece(plan.assignments, selectedId); void persist().then(() => { refreshInspector(); redraw(); }); }
  };
  window.addEventListener('keydown', onKey);
  cleanups.push(() => window.removeEventListener('keydown', onKey));

  const ro = new ResizeObserver(() => redraw());
  ro.observe(wrap);
  cleanups.push(() => ro.disconnect());

  const unsub = ctx.store.subscribe(() => { refreshInspector(); redraw(); });
  cleanups.push(unsub);

  // 首帧
  draw(canvas);
  refreshInspector();

  return () => { cleanups.forEach((f) => f()); };
}
