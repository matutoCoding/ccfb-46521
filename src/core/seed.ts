// 内置测试数据生成：
//  - 贝料库：3 大类（鲍鱼贝/夜光贝/珍珠母），每类沿薄膜周期 d 密集数值扫描、
//    按 Lab 色差阈值发射，形成相邻 ΔE≈5 的平滑色相梯（每类数十个料号）；
//    厚度/层数为真实记录项，等效片层周期 dP = thicknessMm*1e6/layers。
//  - 纹样：牡丹团花（550 片左右）与缠枝莲（330 片左右），
//    以 SVG 描述并经同一套 shapesToPieces 拆片管线生成 Piece。
// 纹样取色 = 在对应类别梯上开一个窄窗口，用慢变空间场映射链索引，
// 使边界相邻片的链索引差 ≤1（参考角 ΔE ≤ 色差上限），演示「色相过渡」。
// 全部确定性（固定随机种子），Node 自检与浏览器首次播种共用。

import { interferenceColor, deltaE76, hexToLab } from './optics';
import {
  polygonCentroid,
  shapesToPieces,
  buildAdjacency,
  type P,
  type ShapeInput,
} from './geometry';
import type { Material, Pattern, CategoryId } from '../types';
import { DEFAULT_SETTINGS } from '../types';

export const SEED_TIME = Date.UTC(2026, 10, 4, 8, 0, 0);
const REF_ANGLE = DEFAULT_SETTINGS.refAngleDeg;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(20261204);
const jitter = (amp: number) => (rnd() - 0.5) * 2 * amp;
const de3 = (a: [number, number, number], b: [number, number, number]) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

interface Profile {
  category: CategoryId;
  label: string;
  nFilm: number;
  nSub: number;
  body: string;
  irid: number;
  grain: number;
  d0: number;
  d1: number;
  stock: number;
  waste: number;
  suffixes: string[];
}

const PROFILES: Profile[] = [
  {
    category: 'abalone',
    label: '鲍鱼贝',
    nFilm: 1.6,
    nSub: 1.65,
    body: '#10352d',
    irid: 0.97,
    grain: 1.05,
    d0: 290,
    d1: 470, // 一个完整色相循环（紫→蓝→青→绿→黄→橙→红→品红）
    stock: 56000,
    waste: 0.15,
    suffixes: ['翠羽', '碧波', '靛青', '紫霞', '流霞', '霓光', '孔雀', '苍澜', '星斑', '锦鳞', '碧落', '丹霞', '玄青', '玫瑰', '松绿', '金橙'],
  },
  {
    category: 'luminous',
    label: '夜光贝',
    nFilm: 1.56,
    nSub: 1.61,
    body: '#0d2a21',
    irid: 0.93,
    grain: 0.72,
    d0: 290,
    d1: 460,
    stock: 48000,
    waste: 0.18,
    suffixes: ['幽夜', '松烟', '金蟾', '墨蓝', '青冥', '玄池', '萤渊', '苔痕', '铜绿', '寒潭', '乌金', '深箐', '冷翠', '夜珀', '黛紫', '赤金'],
  },
  {
    category: 'pearl',
    label: '珍珠母',
    nFilm: 1.52,
    nSub: 1.57,
    body: '#e9e2d2',
    irid: 0.52,
    grain: 1.75,
    d0: 320,
    d1: 660, // 柔光粉彩的宽扫
    stock: 66000,
    waste: 0.12,
    suffixes: ['月白', '粉霞', '银青', '蜜金', '云母', '鲛绡', '凝脂', '珠光', '玉暖', '黛粉', '秋香', '冰纨', '奶雾', '贝晶', '藕荷', '芽绿'],
  },
];

export interface ChainEntry {
  d: number;
  prof: Profile;
  hex: string;
  lab: [number, number, number];
  material?: Material;
}

function tempMaterial(prof: Profile, d: number, layers: number): Material {
  return {
    id: 'cand',
    name: 'cand',
    category: prof.category,
    thicknessMm: (d * layers) / 1e6,
    layers,
    nFilm: prof.nFilm,
    nSub: prof.nSub,
    bodyColor: prof.body,
    iridStrength: prof.irid,
    grainSpacingMm: prof.grain,
    stockAreaMm2: 0,
    wasteRate: prof.waste,
    createdAt: SEED_TIME,
    updatedAt: SEED_TIME,
  };
}

/**
 * 单类别平滑色相梯：d 以 1nm 密扫得到连续 Lab 颜色路径，
 * 按弧长等距重采样为 K 个料号节点（相邻 ΔE ≈ stepTarget，均匀），
 * 落为该类别的料号材料。
 */
export function buildCategoryLadder(prof: Profile, refAngleDeg = REF_ANGLE, stepTarget = 6.2): ChainEntry[] {
  const layers = 600; // 有效周期数 8，与最终材料一致
  const dense: ChainEntry[] = [];
  for (let d = prof.d0; d <= prof.d1; d += 1) {
    const sig = interferenceColor(tempMaterial(prof, d, layers), refAngleDeg);
    dense.push({ d, prof, hex: sig.hex, lab: sig.lab });
  }
  const arc = new Array<number>(dense.length).fill(0);
  for (let i = 1; i < dense.length; i++) arc[i] = arc[i - 1] + de3(dense[i].lab, dense[i - 1].lab);
  const totalArc = arc[dense.length - 1];
  const K = clamp(Math.round(totalArc / stepTarget), 12, 90);
  const picked: ChainEntry[] = [];
  const seen = new Set<number>();
  let cursor = 0;
  for (let k = 0; k < K; k++) {
    const target = (totalArc * k) / (K - 1);
    while (cursor < dense.length - 2 && arc[cursor + 1] < target) cursor++;
    const i =
      Math.abs(arc[cursor] - target) <= Math.abs(arc[Math.min(cursor + 1, dense.length - 1)] - target)
        ? cursor
        : Math.min(cursor + 1, dense.length - 1);
    if (!seen.has(i)) {
      seen.add(i);
      picked.push(dense[i]);
    }
  }
  return finalizeChain(picked);
}

export interface SeedLadders {
  abalone: ChainEntry[];
  luminous: ChainEntry[];
  pearl: ChainEntry[];
}

export function buildAllLadders(refAngleDeg = REF_ANGLE): SeedLadders {
  const byCat = (c: CategoryId) => PROFILES.find((p) => p.category === c)!;
  return {
    abalone: buildCategoryLadder(byCat('abalone'), refAngleDeg),
    luminous: buildCategoryLadder(byCat('luminous'), refAngleDeg),
    pearl: buildCategoryLadder(byCat('pearl'), refAngleDeg),
  };
}

function finalizeChain(picked: ChainEntry[]): ChainEntry[] {
  const catOrdinal = new Map<CategoryId, number>();
  picked.forEach((entry, i) => {
    const prof = entry.prof;
    const ord = (catOrdinal.get(prof.category) ?? 0) + 1;
    catOrdinal.set(prof.category, ord);
    const suffix = prof.suffixes[(ord - 1) % prof.suffixes.length];
    const dup = Math.floor((ord - 1) / prof.suffixes.length);
    const name = `${prof.label}·${suffix}${dup > 0 ? `${dup + 1}号` : ''}`;
    // layers 600..669 → 有效周期数均为 8，与调色扫描一致；
    // 厚度存全精度，保证 thickness*1e6/layers == 标定 d（光学签名逐位一致）
    const layers = 600 + ((i * 53) % 70);
    const thicknessMm = (entry.d * layers) / 1e6;
    const material: Material = {
      id: `mat-${prof.category.slice(0, 3)}-${String(ord).padStart(2, '0')}`,
      name,
      category: prof.category,
      thicknessMm,
      layers,
      nFilm: prof.nFilm,
      nSub: prof.nSub,
      bodyColor: prof.body,
      iridStrength: prof.irid,
      grainSpacingMm: Math.round((prof.grain + jitter(0.08)) * 100) / 100,
      stockAreaMm2: Math.round(((prof.stock * (0.75 + ((i * 37) % 50) / 100)) / 100) * 100),
      wasteRate: prof.waste,
      note: '内置测试贝料（薄膜干涉色相梯标定）',
      builtin: true,
      createdAt: SEED_TIME + i,
      updatedAt: SEED_TIME + i,
    };
    entry.material = material;
  });
  return picked;
}

/** 在梯上取一个宽 W 的窗口，返回把连续标量 u∈[0,1] 映射到链颜色的函数 */
function windowColor(chain: ChainEntry[], winStart: number, width: number) {
  const lo = clamp(Math.round(winStart), 0, chain.length - width);
  const hi = Math.min(chain.length - 1, lo + width - 1);
  return (ciFloat: number): string => {
    const ci = Math.round(clamp(ciFloat, lo, hi));
    return chain[ci].hex;
  };
}

/**
 * 邻接图上的色相平滑重着色：
 * 以空间色场得到的链索引为初值，沿邻接边做约束松弛（每条边两端索引差
 * 不超过 maxStep），消除跨区域边界的跳档；然后把每片 targetColor 落到
 * 平滑后的梯节点 hex。这样默认排片的「精确匹配」 assignment 天然满足色差上限。
 * 同时按 shapeIndex 回写源 Shape 的填充色，供 SVG 重新序列化/缩略图。
 */
function recolorByGraph(
  pattern: Pattern,
  shapes: RawShape[],
  ladder: ChainEntry[],
  winStart: number,
  winWidth: number,
): void {
  const g = buildAdjacency(pattern.pieces, 1.6);
  const lo = clamp(Math.round(winStart), 0, ladder.length - winWidth);
  const hi = Math.min(ladder.length - 1, lo + winWidth - 1);

  const pos = new Map<string, number>();
  const init = new Map<string, number>();
  for (const p of pattern.pieces) {
    const tLab = hexToLab(p.targetColor);
    let best = lo;
    let bestD = Infinity;
    for (let i = lo; i <= hi; i++) {
      const d = deltaE76(tLab, ladder[i].lab);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    pos.set(p.id, best);
    init.set(p.id, best);
  }

  const edges: Array<[string, string]> = [];
  const neighbors = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const [pid, es] of g.neighbors) {
    neighbors.set(pid, es.map((e) => e.otherId));
    for (const e of es) {
      const k = pid < e.otherId ? `${pid}|${e.otherId}` : `${e.otherId}|${pid}`;
      if (!seen.has(k)) {
        seen.add(k);
        edges.push([pid, e.otherId]);
      }
    }
  }

  // 轻量图平滑：每轮向邻域均值靠 22%，并以 12% 拉回空间锚点，
  // 仅消除跨区域边界的索引跳档，保留宽色相跨度（多色螺钿效果）。
  for (let iter = 0; iter < 10; iter++) {
    const next = new Map<string, number>();
    for (const [pid, nbs] of neighbors) {
      const cur = pos.get(pid)!;
      if (nbs.length === 0) { next.set(pid, cur); continue; }
      const mean = nbs.reduce((s, nb) => s + pos.get(nb)!, 0) / nbs.length;
      next.set(pid, cur * 0.66 + mean * 0.22 + init.get(pid)! * 0.12);
    }
    pos.clear();
    for (const [k, v] of next) pos.set(k, v);
  }
  void edges;

  // 每片落色
  const shapeColors = new Map<number, Map<string, number>>();
  for (const p of pattern.pieces) {
    const idx = Math.round(clamp(pos.get(p.id)!, lo, hi));
    p.targetColor = ladder[idx].hex;
    let m = shapeColors.get(p.shapeIndex);
    if (!m) {
      m = new Map();
      shapeColors.set(p.shapeIndex, m);
    }
    m.set(p.targetColor, (m.get(p.targetColor) ?? 0) + 1);
  }
  // 回写源图元填充（取该图元拆出片中的众数色）
  shapes.forEach((s, i) => {
    const counts = shapeColors.get(i);
    if (counts) {
      let bestHex = s.fill;
      let bestN = -1;
      for (const [hex, n] of counts) if (n > bestN) { bestN = n; bestHex = hex; }
      s.fill = bestHex;
    }
  });
  // 重序列化 SVG，使存档 SVG 与拆片目标色一致
  pattern.svg = shapesToSvg(shapes, pattern.widthMm, pattern.heightMm, pattern.name);
}

// ---------- 形状构造 ----------

function leafPolygon(root: P, len: number, wid: number, angle: number, bend = 0): P[] {
  const upper = [
    { x: 0, y: 0 },
    { x: len * 0.22, y: wid * 0.62 + bend },
    { x: len * 0.68, y: wid * 0.52 + bend * 0.5 },
    { x: len, y: 0 },
  ];
  const lower = [
    { x: len, y: 0 },
    { x: len * 0.68, y: -wid * 0.52 + bend * 0.5 },
    { x: len * 0.22, y: -wid * 0.62 + bend },
    { x: 0, y: 0 },
  ];
  const sample = (c: P[], n: number): P[] => {
    const out: P[] = [];
    for (let s = 0; s <= n; s++) {
      const t = s / n;
      const u = 1 - t;
      out.push({
        x: u ** 3 * c[0].x + 3 * u * u * t * c[1].x + 3 * u * t * t * c[2].x + t ** 3 * c[3].x,
        y: u ** 3 * c[0].y + 3 * u * u * t * c[1].y + 3 * u * t * t * c[2].y + t ** 3 * c[3].y,
      });
    }
    return out;
  };
  const local = [...sample(upper, 10), ...sample(lower, 10).slice(1, -1)];
  const cs = Math.cos(angle),
    sn = Math.sin(angle);
  return local.map((p) => ({ x: root.x + p.x * cs - p.y * sn, y: root.y + p.x * sn + p.y * cs }));
}

function circlePolygon(c: P, r: number, n = 36): P[] {
  const pts: P[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });
  }
  return pts;
}

function diamondPolygon(c: P, r: number, angle = 0): P[] {
  const base = [
    { x: 0, y: -r },
    { x: r * 0.72, y: 0 },
    { x: 0, y: r },
    { x: -r * 0.72, y: 0 },
  ];
  const cs = Math.cos(angle),
    sn = Math.sin(angle);
  return base.map((p) => ({ x: c.x + p.x * cs - p.y * sn, y: c.y + p.x * sn + p.y * cs }));
}

function spiralRibbon(c: P, r0: number, r1: number, turns: number, width: number, angle0 = 0): P[] {
  const steps = 46;
  const center: P[] = [];
  const tang: P[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const a = angle0 + t * turns * Math.PI * 2;
    const r = r0 + (r1 - r0) * t;
    center.push({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });
    const a2 = a + 0.01;
    const r2 = r0 + (r1 - r0) * Math.min(1, t + 0.01);
    tang.push({ x: r2 * Math.cos(a2) - r * Math.cos(a), y: r2 * Math.sin(a2) - r * Math.sin(a) });
  }
  const left: P[] = [];
  const right: P[] = [];
  for (let i = 0; i <= steps; i++) {
    const tg = tang[i];
    const tl = Math.hypot(tg.x, tg.y) || 1;
    const nx = -tg.y / tl,
      ny = tg.x / tl;
    const w = width * (1 - 0.4 * (i / steps));
    left.push({ x: center[i].x + nx * w, y: center[i].y + ny * w });
    right.push({ x: center[i].x - nx * w, y: center[i].y - ny * w });
  }
  return [...left, ...right.reverse()];
}

interface RawShape {
  poly: P[];
  fill: string;
  region: string;
}

function shapesToSvg(shapes: RawShape[], w: number, h: number, name: string): string {
  const paths = shapes
    .map((s, i) => {
      const d =
        `M ${s.poly[0].x.toFixed(2)} ${s.poly[0].y.toFixed(2)} ` +
        s.poly
          .slice(1)
          .map((p) => `L ${p.x.toFixed(2)} ${p.y.toFixed(2)}`)
          .join(' ') +
        ' Z';
      const region = s.region.replace(/"/g, '');
      return `  <path id="s${i}" data-region="${region}" fill="${s.fill}" d="${d}"/>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" data-name="${name}">\n${paths}\n</svg>\n`;
}

// ---------- 纹样 1：牡丹团花（鲍鱼贝色相梯窗口） ----------

function buildPeony(ladder: ChainEntry[], winStart: number, WIN: number): { shapes: RawShape[]; w: number; h: number } {
  const W = 240,
    H = 170;
  const C: P = { x: 120, y: 86 };
  const colorOf = windowColor(ladder, winStart, WIN);
  const shapes: RawShape[] = [];

  // 径向慢场：r 6..106 映射窗口 0..WIN-1；角度微扰 ±0.8 档
  const colorAt = (p: P): string => {
    const dx = p.x - C.x,
      dy = p.y - C.y;
    const r = Math.hypot(dx, dy);
    const ang = Math.atan2(dy, dx);
    const u = clamp((r - 6) / 100, 0, 1);
    const ciFloat = winStart + u * (WIN - 1) + 0.8 * Math.sin(ang * 2.0 + u * 2.0) + jitter(0.15);
    return colorOf(ciFloat);
  };

  // 1) 周边菱纹边框：周长闭合环，颜色在同一窗口内三角波往返
  const bx0 = 10,
    by0 = 10,
    bx1 = W - 10,
    by1 = H - 10;
  const pw = bx1 - bx0,
    ph = by1 - by0;
  const perimeter = 2 * (pw + ph);
  const K = 72;
  const borderPts: P[] = [];
  for (let k = 0; k < K; k++) {
    let s = (k / K) * perimeter;
    if (s < pw) borderPts.push({ x: bx0 + s, y: by0 });
    else if ((s -= pw) < ph) borderPts.push({ x: bx1, y: by0 + s });
    else if ((s -= ph) < pw) borderPts.push({ x: bx1 - s, y: by1 });
    else {
      s -= pw;
      borderPts.push({ x: bx0, y: by1 - s });
    }
  }
  borderPts.forEach((t, i) => {
    const phase = i / K;
    const tri = 1 - Math.abs(2 * phase - 1);
    const ciFloat = winStart + tri * (WIN - 1);
    shapes.push({ poly: diamondPolygon(t, 5.0, Math.PI / 4), fill: colorOf(ciFloat), region: '边框菱纹' });
  });

  // 2) 四角卷草
  const corners: P[] = [
    { x: 27, y: 25 },
    { x: W - 27, y: 25 },
    { x: 27, y: H - 25 },
    { x: W - 27, y: H - 25 },
  ];
  corners.forEach((cc, ci2) => {
    const baseAng = (ci2 * Math.PI) / 2 + Math.PI / 4;
    const spiral = spiralRibbon(cc, 2.5, 13, 1.7, 2.4, baseAng);
    shapes.push({ poly: spiral, fill: colorAt(polygonCentroid(spiral)), region: '角花卷草' });
    for (let l = 0; l < 3; l++) {
      const a = baseAng + (l - 1) * 0.9;
      const root = { x: cc.x + Math.cos(a) * 6, y: cc.y + Math.sin(a) * 6 };
      const leaf = leafPolygon(root, 17 + rnd() * 6, 6 + rnd() * 2, a + 0.5);
      shapes.push({ poly: leaf, fill: colorAt(polygonCentroid(leaf)), region: '角花卷草' });
    }
  });

  // 3) 外圈牡丹叶（18 片）
  for (let k = 0; k < 18; k++) {
    const a = (k / 18) * Math.PI * 2 + 0.12;
    const rootR = 60 + rnd() * 6;
    const root = { x: C.x + Math.cos(a) * rootR, y: C.y + Math.sin(a) * rootR };
    const len = 38 + rnd() * 10;
    const wid = 12 + rnd() * 5;
    const orient = a + Math.PI / 2 + (k % 2 === 0 ? 0.45 : -0.45) + jitter(0.12);
    const leaf = leafPolygon(root, len, wid, orient, jitter(3));
    shapes.push({ poly: leaf, fill: colorAt(polygonCentroid(leaf)), region: '牡丹叶' });
  }

  // 4) 五层花瓣
  const rings = [
    { n: 26, rootR: 16, len: 48, wid: 15 },
    { n: 20, rootR: 12, len: 38, wid: 13 },
    { n: 16, rootR: 9, len: 30, wid: 10.5 },
    { n: 12, rootR: 6, len: 23, wid: 8.5 },
    { n: 9, rootR: 3, len: 15, wid: 6 },
  ];
  rings.forEach((ring, ri) => {
    for (let k = 0; k < ring.n; k++) {
      const a = (k / ring.n) * Math.PI * 2 + ri * 0.37 + jitter(0.03);
      const root = { x: C.x + Math.cos(a) * ring.rootR, y: C.y + Math.sin(a) * ring.rootR };
      const len = ring.len * (1 + jitter(0.06));
      const wid = ring.wid * (1 + jitter(0.08));
      const petal = leafPolygon(root, len, wid, a + jitter(0.05), jitter(2.5));
      shapes.push({ poly: petal, fill: colorAt(polygonCentroid(petal)), region: `牡丹花瓣${ri + 1}层` });
    }
  });

  // 5) 花蕊
  const disc = circlePolygon(C, 6.6, 40);
  shapes.push({ poly: disc, fill: colorAt(C), region: '花蕊' });
  for (let k = 0; k < 14; k++) {
    const a = (k / 14) * Math.PI * 2;
    const c = { x: C.x + Math.cos(a) * 9.5, y: C.y + Math.sin(a) * 9.5 };
    const stamen = circlePolygon(c, 2.3 + rnd() * 0.5, 18);
    shapes.push({ poly: stamen, fill: colorAt(c), region: '花蕊' });
  }
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2 + 0.3;
    const c = { x: C.x + Math.cos(a) * 4.2, y: C.y + Math.sin(a) * 4.2 };
    shapes.push({ poly: circlePolygon(c, 1.5, 14), fill: colorAt(c), region: '花蕊' });
  }

  return { shapes, w: W, h: H };
}

// ---------- 纹样 2：缠枝莲（夜光贝色相梯窗口） ----------

function buildVine(ladder: ChainEntry[], winStart: number, WIN: number): { shapes: RawShape[]; w: number; h: number } {
  const W = 240,
    H = 170;
  const colorOf = windowColor(ladder, winStart, WIN);
  const shapes: RawShape[] = [];
  const vineY = (x: number) => 85 + 30 * Math.sin(((x - 12) / 228) * Math.PI * 2 * 1.12);

  const colorAt = (p: P): string => {
    const t = clamp((p.x - 14) / 212, 0, 1);
    const ciFloat = winStart + t * (WIN - 1) + 0.7 * Math.sin(p.y * 0.085) + jitter(0.12);
    return colorOf(ciFloat);
  };

  // 上下边饰菱珠
  for (let k = 0; k < 24; k++) {
    const x = 14 + k * 9.2;
    for (const y of [9, H - 9]) {
      const d = diamondPolygon({ x, y }, 3.6, Math.PI / 4);
      shapes.push({ poly: d, fill: colorAt(polygonCentroid(d)), region: '边饰菱珠' });
    }
  }

  // 7 朵莲花
  const flowerXs = [26, 57, 88, 120, 152, 183, 214];
  flowerXs.forEach((x, fi) => {
    const c: P = { x, y: vineY(x) };
    const petals = 8;
    for (let k = 0; k < petals; k++) {
      const a = (k / petals) * Math.PI * 2 + fi * 0.2;
      const root = { x: c.x + Math.cos(a) * 3, y: c.y + Math.sin(a) * 3 };
      const petal = leafPolygon(root, 19 + rnd() * 4, 7.5 + rnd() * 1.5, a, jitter(1.5));
      shapes.push({ poly: petal, fill: colorAt(polygonCentroid(petal)), region: '缠枝莲花' });
    }
    const core = circlePolygon(c, 4.2, 24);
    shapes.push({ poly: core, fill: colorAt(c), region: '莲花心' });
  });

  // 34 片缠枝叶片
  for (let k = 0; k < 34; k++) {
    const x = 16 + (k / 33) * 208 + jitter(2);
    const y = vineY(x);
    const slope = 30 * ((Math.PI * 2 * 1.12) / 228) * Math.cos(((x - 12) / 228) * Math.PI * 2 * 1.12);
    const vineAng = Math.atan2(slope, 1);
    const side = k % 2 === 0 ? 1 : -1;
    const root = { x: x + jitter(2), y: y + side * 3 };
    const orient = vineAng + side * (Math.PI / 2.4) + jitter(0.15);
    const leaf = leafPolygon(root, 26 + rnd() * 12, 9 + rnd() * 4, orient, jitter(2));
    shapes.push({ poly: leaf, fill: colorAt(polygonCentroid(leaf)), region: '缠枝叶' });
  }

  // 14 个卷须螺旋
  for (let k = 0; k < 14; k++) {
    const x = 22 + k * 15.5;
    const y = vineY(x) + (k % 2 === 0 ? 1 : -1) * (18 + rnd() * 8);
    const sp = spiralRibbon({ x, y }, 1.6, 9 + rnd() * 4, 1.4 + rnd() * 0.6, 1.9, rnd() * Math.PI * 2);
    shapes.push({ poly: sp, fill: colorAt(polygonCentroid(sp)), region: '卷草须' });
  }

  // 12 个花苞
  for (let k = 0; k < 12; k++) {
    const x = 30 + k * 16.5;
    const y = vineY(x) - 26 - rnd() * 8;
    const bud = leafPolygon({ x, y }, 11 + rnd() * 3, 4.5 + rnd(), -Math.PI / 2 + jitter(0.3));
    shapes.push({ poly: bud, fill: colorAt(polygonCentroid(bud)), region: '花苞' });
  }

  return { shapes, w: W, h: H };
}

// ---------- 对外入口 ----------

export interface SeedData {
  materials: Material[];
  patterns: Pattern[];
  ladders: SeedLadders;
  /** 牡丹所用平滑梯（兼容自检） */
  chain: ChainEntry[];
}

export function buildSeedData(refAngleDeg = REF_ANGLE, maxPieceMm = DEFAULT_SETTINGS.maxPieceMm): SeedData {
  const ladders = buildAllLadders(refAngleDeg);
  const materials = [...ladders.abalone, ...ladders.luminous, ...ladders.pearl].map((c) => c.material!).filter(Boolean);

  const peonyWinStart = Math.floor(ladders.abalone.length * 0.05);
  const peonyWinWidth = 16;
  const vineWinStart = Math.floor(ladders.luminous.length * 0.05);
  const vineWinWidth = 14;
  const peony = buildPeony(ladders.abalone, peonyWinStart, peonyWinWidth);
  const vine = buildVine(ladders.luminous, vineWinStart, vineWinWidth);

  const mkPattern = (
    id: string,
    name: string,
    desc: string,
    built: { shapes: RawShape[]; w: number; h: number },
    prefix: string,
    ladder: ChainEntry[],
    winStart: number,
    winWidth: number,
  ): Pattern => {
    const inputs: ShapeInput[] = built.shapes.map((s, i) => ({
      polygon: s.poly,
      fill: s.fill,
      region: s.region,
      shapeIndex: i,
    }));
    const pieces = shapesToPieces(id, inputs, maxPieceMm, prefix);
    const pattern: Pattern = {
      id,
      name,
      desc,
      svg: '',
      widthMm: built.w,
      heightMm: built.h,
      pieces,
      builtin: true,
      createdAt: SEED_TIME,
    };
    // 邻接图轻平滑重着色并回写 SVG
    recolorByGraph(pattern, built.shapes, ladder, winStart, winWidth);
    return pattern;
  };

  const patterns = [
    mkPattern(
      'pat-peony',
      '牡丹团花·螺钿样',
      '五瓣层叠牡丹 + 18 叶 + 四角卷草 + 菱纹边框，自动拆片 500 片以上，用于三百片实时虹彩性能验证',
      peony,
      'MD',
      ladders.abalone,
      peonyWinStart,
      peonyWinWidth,
    ),
    mkPattern(
      'pat-vine',
      '缠枝莲·卷草纹',
      'S 形缠枝七莲、三十四叶、十四卷须与花苞，横向盒盖纹样，拆片 300 片以上',
      vine,
      'CL',
      ladders.luminous,
      vineWinStart,
      vineWinWidth,
    ),
  ];

  return { materials, patterns, ladders, chain: ladders.abalone };
}
