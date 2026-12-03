// 几何工具：多边形度量、耳切三角化、SVG path 展平、半平面裁剪、
// 按最大可切边长递归拆片、纹理主轴、邻接图构建。
// 全部为纯 TS（无 DOM 依赖），可在 Node 自检中运行。

import type { Vec2, Box, Piece } from '../types';

export type P = Vec2;

export const pt = (x: number, y: number): P => ({ x, y });
export const dist = (a: P, b: P): number => Math.hypot(a.x - b.x, a.y - b.y);

export function polygonArea(poly: P[]): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    a += (poly[j].x + poly[i].x) * (poly[j].y - poly[i].y);
  }
  return Math.abs(a / 2);
}

export function signedArea(poly: P[]): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    a += (poly[j].x + poly[i].x) * (poly[j].y - poly[i].y);
  }
  return a / 2;
}

export function polygonCentroid(poly: P[]): P {
  let cx = 0,
    cy = 0,
    a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const f = poly[j].x * poly[i].y - poly[i].x * poly[j].y;
    a += f;
    cx += (poly[j].x + poly[i].x) * f;
    cy += (poly[j].y + poly[i].y) * f;
  }
  if (Math.abs(a) < 1e-9) {
    const n = poly.length;
    return { x: poly.reduce((s, p) => s + p.x, 0) / n, y: poly.reduce((s, p) => s + p.y, 0) / n };
  }
  a *= 0.5;
  return { x: cx / (6 * a), y: cy / (6 * a) };
}

export function polygonBBox(poly: P[]): Box {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const p of poly) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function pointInPolygon(p: P, poly: P[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i],
      b = poly[j];
    if (
      (a.y > p.y) !== (b.y > p.y) &&
      p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y || 1e-12) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

export function distancePointSegment(p: P, a: P, b: P): number {
  const vx = b.x - a.x,
    vy = b.y - a.y;
  const wx = p.x - a.x,
    wy = p.y - a.y;
  const len2 = vx * vx + vy * vy;
  let t = len2 > 0 ? (wx * vx + wy * vy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const qx = a.x + t * vx,
    qy = a.y + t * vy;
  return Math.hypot(p.x - qx, p.y - qy);
}

/** 两多边形边界之间的最小距离（顶点-边 + 边-边采样由点-段覆盖） */
export function polygonEdgeDistance(a: P[], b: P[]): number {
  let min = Infinity;
  for (let i = 0; i < a.length; i++) {
    const a1 = a[i],
      a2 = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      const b1 = b[j],
        b2 = b[(j + 1) % b.length];
      min = Math.min(
        min,
        distancePointSegment(a1, b1, b2),
        distancePointSegment(a2, b1, b2),
        distancePointSegment(b1, a1, a2),
        distancePointSegment(b2, a1, a2),
      );
    }
  }
  return min;
}

/** 多边形主轴方向角（PCA，弧度，0=+X） */
export function principalAxisAngle(poly: P[]): number {
  const c = polygonCentroid(poly);
  let sxx = 0,
    syy = 0,
    sxy = 0;
  for (const p of poly) {
    const dx = p.x - c.x,
      dy = p.y - c.y;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  // 协方差矩阵主特征向量角
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return theta;
}

export function transformPolygon(poly: P[], c: P, rot: number, flip: boolean): P[] {
  const cs = Math.cos(rot),
    sn = Math.sin(rot);
  return poly.map((p) => {
    let dx = p.x - c.x;
    const dy0 = p.y - c.y;
    if (flip) dx = -dx; // 镜面翻转（绕 y 轴视觉等价：x 镜像）
    const x = c.x + dx * cs - dy0 * sn;
    const y = c.y + dx * sn + dy0 * cs;
    return { x, y };
  });
}

/**
 * Sutherland–Hodgman 半平面裁剪：保留满足 n·p <= c 的部分。
 */
export function clipHalfPlane(poly: P[], nx: number, ny: number, c: number): P[] {
  if (poly.length === 0) return [];
  const out: P[] = [];
  const f = (p: P) => nx * p.x + ny * p.y - c;
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i];
    const prev = poly[(i + poly.length - 1) % poly.length];
    const fc = f(cur),
      fp = f(prev);
    const curIn = fc <= 1e-9;
    const prevIn = fp <= 1e-9;
    if (curIn) {
      if (!prevIn) {
        const t = fp / (fp - fc);
        out.push({ x: prev.x + (cur.x - prev.x) * t, y: prev.y + (cur.y - prev.y) * t });
      }
      out.push(cur);
    } else if (prevIn) {
      const t = fp / (fp - fc);
      out.push({ x: prev.x + (cur.x - prev.x) * t, y: prev.y + (cur.y - prev.y) * t });
    }
  }
  // 去重连续重合点
  const clean: P[] = [];
  for (const p of out) {
    const last = clean[clean.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-6) clean.push(p);
  }
  if (clean.length > 1 && dist(clean[0], clean[clean.length - 1]) < 1e-6) clean.pop();
  return clean;
}

/**
 * 把一个大多边形递归拆成边长不超过 maxDimMm 的小片。
 * 沿较长包围盒轴中点对切；过小的片直接保留。
 */
export function splitToMaxSize(poly: P[], maxDimMm: number, depth = 0): P[][] {
  const clean = dedupePoly(poly);
  if (clean.length < 3) return [];
  const bb = polygonBBox(clean);
  const longest = Math.max(bb.w, bb.h);
  const area = polygonArea(clean);
  const minStop = Math.max(2.5, maxDimMm * 0.18);
  if (longest <= maxDimMm || depth > 14 || longest <= minStop || area < 1.2) {
    return [clean];
  }
  if (bb.w >= bb.h) {
    const mid = bb.x + bb.w / 2;
    const left = clipHalfPlane(clean, 1, 0, mid);
    const right = clipHalfPlane(clean, -1, 0, -mid);
    return [
      ...splitToMaxSize(left, maxDimMm, depth + 1),
      ...splitToMaxSize(right, maxDimMm, depth + 1),
    ];
  } else {
    const mid = bb.y + bb.h / 2;
    const bottom = clipHalfPlane(clean, 0, 1, mid);
    const top = clipHalfPlane(clean, 0, -1, -mid);
    return [
      ...splitToMaxSize(bottom, maxDimMm, depth + 1),
      ...splitToMaxSize(top, maxDimMm, depth + 1),
    ];
  }
}

export function dedupePoly(poly: P[]): P[] {
  const out: P[] = [];
  for (const p of poly) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-5) out.push(p);
  }
  if (out.length > 2 && dist(out[0], out[out.length - 1]) < 1e-5) out.pop();
  return out;
}

/**
 * 耳切三角化（返回顶点索引；简单多边形）。失败时回退扇形。
 */
export function triangulate(poly: P[]): number[] {
  const n = poly.length;
  if (n < 3) return [];
  const area = signedArea(poly);
  const verts = poly.map((_, i) => i);
  if (area < 0) verts.reverse(); // 统一为 CCW
  const indices: number[] = [];
  const inEar = (a: number, b: number, c: number, i: number): boolean => {
    const A = poly[a],
      B = poly[b],
      C = poly[c],
      P = poly[i];
    const cross = (u: P, v: P, w: P) => (v.x - u.x) * (w.y - u.y) - (v.y - u.y) * (w.x - u.x);
    const c1 = cross(A, B, P);
    const c2 = cross(B, C, P);
    const c3 = cross(C, A, P);
    const hasNeg = c1 < -1e-9 || c2 < -1e-9 || c3 < -1e-9;
    const hasPos = c1 > 1e-9 || c2 > 1e-9 || c3 > 1e-9;
    return !(hasNeg && hasPos);
  };
  let guard = 0;
  while (verts.length > 3 && guard++ < n * n) {
    let earFound = false;
    for (let i = 0; i < verts.length; i++) {
      const ia = verts[(i + verts.length - 1) % verts.length];
      const ib = verts[i];
      const ic = verts[(i + 1) % verts.length];
      const A = poly[ia],
        B = poly[ib],
        C = poly[ic];
      // 凸性
      const crossABC = (B.x - A.x) * (C.y - B.y) - (B.y - A.y) * (C.x - B.x);
      if (crossABC <= 1e-9) continue;
      let isEar = true;
      for (const vi of verts) {
        if (vi === ia || vi === ib || vi === ic) continue;
        if (pointInPolygon(poly[vi], [A, B, C]) && inEar(ia, ib, ic, vi)) {
          isEar = false;
          break;
        }
      }
      if (isEar) {
        indices.push(ia, ib, ic);
        verts.splice(i, 1);
        earFound = true;
        break;
      }
    }
    if (!earFound) break;
  }
  if (verts.length === 3) indices.push(verts[0], verts[1], verts[2]);
  if (indices.length < 3) {
    // 回退：绕质心扇形
    const c = polygonCentroid(poly);
    let best = 0;
    void best;
    for (let i = 0; i < n; i++) {
      // 用质心插入不修改原数组，直接扇形相邻顶点（对星形/凸片可靠）
      indices.push(i, (i + 1) % n);
    }
    // 上面只生成边；真正扇形三角化：
    indices.length = 0;
    for (let i = 1; i < n - 1; i++) indices.push(0, i, i + 1);
    void c;
  }
  return indices;
}

// ---------- SVG path d 展平（纯 TS） ----------

interface PathCmd {
  cmd: string;
  args: number[];
}

function tokenizePath(d: string): PathCmd[] {
  const cmds: PathCmd[] = [];
  const re = /([MmLlHhVvCcSsQqTtAaZz])|(-?\d*\.?\d+(?:[eE][-+]?\d+)?)/g;
  let m: RegExpExecArray | null;
  let cur: string | null = null;
  let args: number[] = [];
  const flush = () => {
    if (cur && args.length) cmds.push({ cmd: cur, args });
    args = [];
  };
  while ((m = re.exec(d))) {
    if (m[1]) {
      flush();
      cur = m[1];
    } else if (m[2] !== undefined) {
      args.push(parseFloat(m[2]));
    }
  }
  flush();
  return cmds;
}

function cubic(p0: P, p1: P, p2: P, p3: P, t: number): P {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
}

function quad(p0: P, p1: P, p2: P, t: number): P {
  const u = 1 - t;
  return {
    x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
    y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
  };
}

/** 椭圆弧参数化（端点->中心），返回采样点 */
function arcPoints(p0: P, rx: number, ry: number, rotDeg: number, largeArc: number, sweep: number, p1: P): P[] {
  const phi = (rotDeg * Math.PI) / 180;
  const cosP = Math.cos(phi),
    sinP = Math.sin(phi);
  const dx = (p0.x - p1.x) / 2,
    dy = (p0.y - p1.y) / 2;
  const x1p = cosP * dx + sinP * dy;
  const y1p = -sinP * dx + cosP * dy;
  let rx2 = rx * rx,
    ry2 = ry * ry;
  const x1p2 = x1p * x1p,
    y1p2 = y1p * y1p;
  const lam = x1p2 / rx2 + y1p2 / ry2;
  if (lam > 1) {
    const s = Math.sqrt(lam);
    rx *= s;
    ry *= s;
    rx2 = rx * rx;
    ry2 = ry * ry;
  }
  let sign = largeArc === sweep ? -1 : 1;
  const num = Math.max(0, rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2);
  const den = rx2 * y1p2 + ry2 * x1p2;
  const coef = sign * Math.sqrt(num / (den || 1e-12));
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;
  const cx = cosP * cxp - sinP * cyp + (p0.x + p1.x) / 2;
  const cy = sinP * cxp + cosP * cyp + (p0.y + p1.y) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => {
    const dot = ux * vx + uy * vy;
    const cross = ux * vy - uy * vx;
    return Math.atan2(cross, dot);
  };
  const theta1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dTheta = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dTheta > 0) dTheta -= 2 * Math.PI;
  if (sweep && dTheta < 0) dTheta += 2 * Math.PI;
  const segs = Math.max(4, Math.ceil(Math.abs(dTheta) / (Math.PI / 24)));
  const pts: P[] = [];
  for (let i = 1; i <= segs; i++) {
    const t = theta1 + (dTheta * i) / segs;
    const ex = cx + rx * Math.cos(t) * cosP - ry * Math.sin(t) * sinP;
    const ey = cy + rx * Math.cos(t) * sinP + ry * Math.sin(t) * cosP;
    pts.push({ x: ex, y: ey });
  }
  return pts;
}

/**
 * 展平 SVG path d 为若干闭合多边形（每个 M 起一个子路径）。
 * 自适应细分贝塞尔；弧按 7.5° 步长采样。
 */
export function flattenPath(d: string, curveSegments = 14): P[][] {
  const cmds = tokenizePath(d);
  const subs: P[][] = [];
  let cur: P = { x: 0, y: 0 };
  let start: P = cur;
  let sub: P[] = [];
  let lastCtrl: P | null = null;
  let lastQuad: P | null = null;

  const pushLine = (p: P) => {
    sub.push(p);
    cur = p;
  };
  const finishSub = () => {
    if (sub.length >= 3) subs.push(dedupePoly(sub));
    sub = [];
  };

  for (const c of cmds) {
    const a = c.args;
    const rel = c.cmd === c.cmd.toLowerCase();
    const C = c.cmd.toUpperCase();
    const toAbs = (x: number, y: number): P => (rel ? { x: cur.x + x, y: cur.y + y } : { x, y });

    switch (C) {
      case 'M': {
        finishSub();
        for (let i = 0; i + 1 < a.length; i += 2) {
          const p = toAbs(a[i], a[i + 1]);
          if (i === 0) {
            cur = p;
            start = p;
            sub = [p];
          } else {
            pushLine(p); // 后续坐标对视为隐式 L
          }
        }
        lastCtrl = null;
        lastQuad = null;
        break;
      }
      case 'L': {
        for (let i = 0; i + 1 < a.length; i += 2) pushLine(toAbs(a[i], a[i + 1]));
        lastCtrl = null;
        lastQuad = null;
        break;
      }
      case 'H': {
        for (const x of a) pushLine(rel ? { x: cur.x + x, y: cur.y } : { x, y: cur.y });
        lastCtrl = null;
        lastQuad = null;
        break;
      }
      case 'V': {
        for (const y of a) pushLine(rel ? { x: cur.x, y: cur.y + y } : { x: cur.x, y });
        lastCtrl = null;
        lastQuad = null;
        break;
      }
      case 'C': {
        for (let i = 0; i + 5 < a.length + 1; i += 6) {
          const p1 = toAbs(a[i], a[i + 1]);
          const p2 = toAbs(a[i + 2], a[i + 3]);
          const p3 = toAbs(a[i + 4], a[i + 5]);
          for (let s = 1; s <= curveSegments; s++) pushLine(cubic(cur, p1, p2, p3, s / curveSegments));
          lastCtrl = p2;
        }
        break;
      }
      case 'S': {
        for (let i = 0; i + 3 < a.length + 1; i += 4) {
          const p1 = lastCtrl ? { x: 2 * cur.x - lastCtrl.x, y: 2 * cur.y - lastCtrl.y } : cur;
          const p2 = toAbs(a[i], a[i + 1]);
          const p3 = toAbs(a[i + 2], a[i + 3]);
          for (let s = 1; s <= curveSegments; s++) pushLine(cubic(cur, p1, p2, p3, s / curveSegments));
          lastCtrl = p2;
        }
        break;
      }
      case 'Q': {
        for (let i = 0; i + 3 < a.length + 1; i += 4) {
          const p1 = toAbs(a[i], a[i + 1]);
          const p2 = toAbs(a[i + 2], a[i + 3]);
          for (let s = 1; s <= curveSegments; s++) pushLine(quad(cur, p1, p2, s / curveSegments));
          lastQuad = p1;
        }
        void lastQuad;
        break;
      }
      case 'T': {
        for (let i = 0; i + 1 < a.length; i += 2) {
          const p1: P = lastQuad ? { x: 2 * cur.x - lastQuad.x, y: 2 * cur.y - lastQuad.y } : cur;
          const p2 = toAbs(a[i], a[i + 1]);
          for (let s = 1; s <= curveSegments; s++) pushLine(quad(cur, p1, p2, s / curveSegments));
          lastQuad = p1;
        }
        break;
      }
      case 'A': {
        for (let i = 0; i + 6 < a.length + 1; i += 7) {
          const rx = a[i],
            ry = a[i + 1],
            rot = a[i + 2],
            large = a[i + 3],
            sweep = a[i + 4];
          const p1 = toAbs(a[i + 5], a[i + 6]);
          const pts = arcPoints(cur, rx, ry, rot, large, sweep, p1);
          for (const p of pts) pushLine(p);
        }
        break;
      }
      case 'Z':
      case 'z': {
        if (sub.length > 2) {
          sub.push({ ...start });
          finishSub();
        }
        cur = start;
        lastCtrl = null;
        lastQuad = null;
        break;
      }
    }
  }
  finishSub();
  return subs;
}

// ---------- 邻接图（空间网格宽相） ----------

export interface AdjEdge {
  otherId: string;
  distMm: number;
}

export interface AdjacencyGraph {
  neighbors: Map<string, AdjEdge[]>;
  edgeCount: number;
}

/**
 * 构建片间邻接：边界最小距离 <= tolMm 即视为相邻（含共边/留漆缝）。
 */
export function buildAdjacency(pieces: Piece[], tolMm = 1.2): AdjacencyGraph {
  const cell = Math.max(tolMm * 2, 6);
  const grid = new Map<string, number[]>();
  const key = (gx: number, gy: number) => `${gx},${gy}`;
  const cellOf = (p: P) => [Math.floor(p.x / cell), Math.floor(p.y / cell)] as const;
  pieces.forEach((pc, idx) => {
    const bb = pc.bbox;
    const x0 = Math.floor(bb.x / cell),
      x1 = Math.floor((bb.x + bb.w) / cell);
    const y0 = Math.floor(bb.y / cell),
      y1 = Math.floor((bb.y + bb.h) / cell);
    for (let gx = x0; gx <= x1; gx++)
      for (let gy = y0; gy <= y1; gy++) {
        const k = key(gx, gy);
        let arr = grid.get(k);
        if (!arr) {
          arr = [];
          grid.set(k, arr);
        }
        arr.push(idx);
      }
  });

  const neighbors = new Map<string, AdjEdge[]>();
  pieces.forEach((p) => neighbors.set(p.id, []));
  const seen = new Set<string>();
  let edgeCount = 0;

  const consider = (i: number, j: number) => {
    if (i === j) return;
    const a = pieces[i],
      b = pieces[j];
    const pairKey = i < j ? `${i}|${j}` : `${j}|${i}`;
    if (seen.has(pairKey)) return;
    seen.add(pairKey);
    // bbox 快速排除
    const gapX = Math.max(0, Math.max(a.bbox.x, b.bbox.x) - Math.min(a.bbox.x + a.bbox.w, b.bbox.x + b.bbox.w));
    const gapY = Math.max(0, Math.max(a.bbox.y, b.bbox.y) - Math.min(a.bbox.y + a.bbox.h, b.bbox.y + b.bbox.h));
    if (Math.hypot(gapX, gapY) > tolMm + 2) return;
    const d = polygonEdgeDistance(a.polygon, b.polygon);
    if (d <= tolMm) {
      neighbors.get(a.id)!.push({ otherId: b.id, distMm: d });
      neighbors.get(b.id)!.push({ otherId: a.id, distMm: d });
      edgeCount++;
    }
  };

  for (const arr of grid.values()) {
    for (let i = 0; i < arr.length; i++)
      for (let j = i + 1; j < arr.length; j++) consider(arr[i], arr[j]);
  }
  return { neighbors, edgeCount };
}

/** 把 Shape 多边形列表转成 Piece 列表（拆片 + 编号 + 度量） */
export interface ShapeInput {
  polygon: P[];
  fill: string;
  region: string;
  shapeIndex: number;
}

let codeSeq = 0;
export function shapesToPieces(
  patternId: string,
  shapes: ShapeInput[],
  maxPieceMm: number,
  codePrefix = 'LD',
): Piece[] {
  codeSeq = 0;
  const pieces: Piece[] = [];
  for (const s of shapes) {
    const parts = splitToMaxSize(s.polygon, maxPieceMm);
    for (const poly of parts) {
      const area = polygonArea(poly);
      if (area < 0.8) continue; // 过滤碎屑
      const c = polygonCentroid(poly);
      const bb = polygonBBox(poly);
      const flow = principalAxisAngle(poly);
      codeSeq++;
      pieces.push({
        id: `${patternId}-p${codeSeq.toString().padStart(4, '0')}`,
        code: `${codePrefix}-${codeSeq.toString().padStart(4, '0')}`,
        patternId,
        region: s.region,
        polygon: poly,
        centroid: c,
        bbox: bb,
        areaMm2: area,
        targetColor: s.fill,
        flowAngle: flow,
        shapeIndex: s.shapeIndex,
      });
    }
  }
  return pieces;
}
