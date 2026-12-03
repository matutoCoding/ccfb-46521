// SVG 导入：把用户 SVG 文本解析为带填充色的多边形 ShapeInput[]（mm 坐标）。
// 浏览器环境使用 DOMParser；path 的 d 展平复用 core/geometry 的纯 TS 实现。

import { flattenPath, type P } from './geometry';
import type { ShapeInput } from './geometry';

export interface SvgParseOptions {
  /** SVG 用户单位 -> mm（默认 1，即 1 用户单位 = 1mm） */
  mmPerUnit?: number;
  /** 目标纹样宽度 mm；给定后优先据此反算 mmPerUnit */
  targetWidthMm?: number;
}

export interface ParsedSvg {
  shapes: ShapeInput[];
  widthMm: number;
  heightMm: number;
  mmPerUnit: number;
  viewWidth: number;
  viewHeight: number;
}

type Mat = [number, number, number, number, number, number]; // a,b,c,d,e,f

function identity(): Mat {
  return [1, 0, 0, 1, 0, 0];
}
function multiply(m1: Mat, m2: Mat): Mat {
  // SVG 矩阵: x' = a*x + c*y + e ; y' = b*x + d*y + f
  const [a, b, c, d, e, f] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a * a2 + c * b2,
    b * a2 + d * b2,
    a * c2 + c * d2,
    b * c2 + d * d2,
    a * e2 + c * f2 + e,
    b * e2 + d * f2 + f,
  ];
}
function applyMat(m: Mat, p: P): P {
  const [a, b, c, d, e, f] = m;
  return { x: a * p.x + c * p.y + e, y: b * p.x + d * p.y + f };
}

/** 解析 SVG transform 属性（translate/scale/rotate/matrix） */
export function parseTransform(attr: string | null | undefined): Mat {
  if (!attr) return identity();
  let m = identity();
  const re = /(matrix|translate|scale|rotate)\s*\(([^)]*)\)/g;
  let mm: RegExpExecArray | null;
  while ((mm = re.exec(attr))) {
    const fn = mm[1];
    const nums = mm[2].split(/[\s,]+/).filter(Boolean).map(Number);
    let t: Mat = identity();
    if (fn === 'matrix' && nums.length === 6) {
      t = [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
    } else if (fn === 'translate') {
      t = [1, 0, 0, 1, nums[0] ?? 0, nums[1] ?? 0];
    } else if (fn === 'scale') {
      const sx = nums[0] ?? 1;
      const sy = nums[1] ?? sx;
      t = [sx, 0, 0, sy, 0, 0];
    } else if (fn === 'rotate') {
      const ang = ((nums[0] ?? 0) * Math.PI) / 180;
      const cos = Math.cos(ang),
        sin = Math.sin(ang);
      if (nums.length >= 3) {
        const cx = nums[1],
          cy = nums[2];
        // rotate(a, cx, cy) = T(cx,cy) * R * T(-cx,-cy)
        const R: Mat = [cos, sin, -sin, cos, 0, 0];
        t = multiply(
          multiply([1, 0, 0, 1, cx, cy], R),
          [1, 0, 0, 1, -cx, -cy],
        );
      } else {
        t = [cos, sin, -sin, cos, 0, 0];
      }
    }
    m = multiply(m, t);
  }
  return m;
}

let colorCtx: CanvasRenderingContext2D | null | undefined;
function normalizeColor(raw: string | null | undefined): string {
  if (!raw) return '#000000';
  const c = raw.trim();
  if (c === 'none' || c === 'transparent') return 'none';
  if (c.startsWith('#') && (c.length === 4 || c.length === 7 || c.length === 9)) {
    if (c.length === 4) {
      return `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}`;
    }
    if (c.length === 9) return c.slice(0, 7); // 忽略 alpha
    return c.toLowerCase();
  }
  // 用 canvas fillStyle 规范化 rgb()/颜色名
  try {
    if (colorCtx === undefined) {
      const cv = document.createElement('canvas');
      colorCtx = cv.getContext('2d');
    }
    if (colorCtx) {
      colorCtx.fillStyle = '#000000';
      colorCtx.fillStyle = c;
      const v = colorCtx.fillStyle;
      if (typeof v === 'string' && v.startsWith('#')) return v.slice(0, 7);
    }
  } catch {
    /* ignore */
  }
  return '#000000';
}

function getFill(el: Element): string {
  const style = (el as HTMLElement).getAttribute?.('style') ?? '';
  const m = style.match(/fill\s*:\s*([^;]+)/i);
  const attr = el.getAttribute('fill');
  return normalizeColor(m?.[1] ?? attr);
}

function roundedRectPoints(x: number, y: number, w: number, h: number, rx: number, ry: number): P[] {
  rx = Math.min(rx, w / 2);
  ry = Math.min(ry, h / 2);
  const pts: P[] = [];
  const corners: Array<[number, number, number]> = [
    [x + w - rx, y + ry, -Math.PI / 2],
    [x + w - rx, y + h - ry, 0],
    [x + rx, y + h - ry, Math.PI / 2],
    [x + rx, y + ry, Math.PI],
  ];
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= 8; i++) {
      const a = a0 + (Math.PI / 2) * (i / 8);
      pts.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
    }
  }
  return pts;
}

function ellipsePoints(cx: number, cy: number, rx: number, ry: number, n = 40): P[] {
  const pts: P[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
  }
  return pts;
}

function parseViewBox(svg: SVGSVGElement): { x: number; y: number; w: number; h: number } | null {
  const vb = svg.getAttribute('viewBox');
  if (vb) {
    const n = vb.split(/[\s,]+/).map(Number);
    if (n.length === 4 && n.every((v) => Number.isFinite(v))) return { x: n[0], y: n[1], w: n[2], h: n[3] };
  }
  return null;
}

/** 解析 SVG 文本为 ShapeInput（坐标已按 mmPerUnit 缩放到 mm） */
export function parseSvgToShapes(svgText: string, opts: SvgParseOptions = {}): ParsedSvg {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const svg = doc.querySelector('svg');
  if (!svg) throw new Error('未找到 <svg> 根元素，请确认导入的是合法 SVG 文件');

  const vb = parseViewBox(svg);
  const widthAttr = parseFloat(svg.getAttribute('width') ?? '');
  const heightAttr = parseFloat(svg.getAttribute('height') ?? '');
  const viewW = vb?.w ?? (Number.isFinite(widthAttr) ? widthAttr : 240);
  const viewH = vb?.h ?? (Number.isFinite(heightAttr) ? heightAttr : 170);

  let mmPerUnit = opts.mmPerUnit ?? 1;
  if (opts.targetWidthMm && opts.targetWidthMm > 0) mmPerUnit = opts.targetWidthMm / viewW;

  const shapes: ShapeInput[] = [];
  let shapeIndex = 0;

  const walk = (el: Element, parentMat: Mat) => {
    const own = parseTransform(el.getAttribute('transform'));
    const mat = multiply(parentMat, own);
    const tag = el.tagName.toLowerCase();

    let localPolys: P[][] = [];
    if (tag === 'path') {
      const d = el.getAttribute('d') ?? '';
      if (d.trim()) localPolys = flattenPath(d);
    } else if (tag === 'rect') {
      const x = parseFloat(el.getAttribute('x') ?? '0') || 0;
      const y = parseFloat(el.getAttribute('y') ?? '0') || 0;
      const w = parseFloat(el.getAttribute('width') ?? '0') || 0;
      const h = parseFloat(el.getAttribute('height') ?? '0') || 0;
      const rx = parseFloat(el.getAttribute('rx') ?? '0') || 0;
      const ry = parseFloat(el.getAttribute('ry') ?? '0') || rx;
      if (w > 0 && h > 0) localPolys = [rx > 0 || ry > 0 ? roundedRectPoints(x, y, w, h, rx || ry, ry || rx) : [
        { x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h },
      ]];
    } else if (tag === 'circle') {
      const cx = parseFloat(el.getAttribute('cx') ?? '0') || 0;
      const cy = parseFloat(el.getAttribute('cy') ?? '0') || 0;
      const r = parseFloat(el.getAttribute('r') ?? '0') || 0;
      if (r > 0) localPolys = [ellipsePoints(cx, cy, r, r)];
    } else if (tag === 'ellipse') {
      const cx = parseFloat(el.getAttribute('cx') ?? '0') || 0;
      const cy = parseFloat(el.getAttribute('cy') ?? '0') || 0;
      const rx = parseFloat(el.getAttribute('rx') ?? '0') || 0;
      const ry = parseFloat(el.getAttribute('ry') ?? '0') || 0;
      if (rx > 0 && ry > 0) localPolys = [ellipsePoints(cx, cy, rx, ry)];
    } else if (tag === 'polygon' || tag === 'polyline') {
      const pts = (el.getAttribute('points') ?? '')
        .split(/[\s,]+/)
        .filter(Boolean)
        .map(Number);
      const poly: P[] = [];
      for (let i = 0; i + 1 < pts.length; i += 2) poly.push({ x: pts[i], y: pts[i + 1] });
      if (poly.length >= 3) localPolys = [tag === 'polyline' ? [...poly, poly[0]] : poly];
    }

    if (localPolys.length > 0) {
      const fill = getFill(el);
      if (fill !== 'none') {
        const region =
          el.getAttribute('data-region') ??
          el.getAttribute('id') ??
          el.getAttribute('class') ??
          `图元${shapeIndex + 1}`;
        const regionName = String(region).split(/\s+/)[0].slice(0, 24);
        for (const poly of localPolys) {
          const mapped = poly.map((p) => {
            const q = applyMat(mat, p);
            return { x: q.x * mmPerUnit, y: q.y * mmPerUnit };
          });
          if (mapped.length >= 3) {
            shapes.push({ polygon: mapped, fill, region: regionName, shapeIndex });
            shapeIndex++;
          }
        }
      }
    }

    for (const child of Array.from(el.children)) walk(child, mat);
  };

  walk(svg, identity());

  return {
    shapes,
    widthMm: viewW * mmPerUnit,
    heightMm: viewH * mmPerUnit,
    mmPerUnit,
    viewWidth: viewW,
    viewHeight: viewH,
  };
}

/** 生成 SVG 缩略图 data URL（<img> 加载，脚本不执行） */
export function svgDataUrl(svgText: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`;
}
