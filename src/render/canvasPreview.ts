// Canvas2D 兜底虹彩渲染器：无 WebGPU 环境（或初始化失败）时使用。
// 同样走轨道相机投影 + CPU 薄膜干涉配色（每料号每帧算一次），保证功能可用。
/* eslint-disable @typescript-eslint/no-explicit-any */
import { transformPolygon, pointInPolygon, type P } from '../core/geometry';
import { interferenceColor } from '../core/optics';
import {
  mat4Perspective,
  mat4LookAt,
  mat4Multiply,
  mat4Invert,
  mat4Transform,
  cameraEye,
  lightDirection,
  rayFromNdc,
  type Mat4,
} from '../lib/math3d';
import type { PreviewRenderer, PreviewScene, PreviewView, RendererStats } from './types';

const FOV = (42 * Math.PI) / 180;
const Z_TOP = 0.6;
const Z_BASE = -0.4;

const LACQUER_CSS: Record<string, string> = {
  black: '#0c0908',
  vermilion: '#a82018',
  clear: '#b9823f',
};

export class CanvasPreviewRenderer implements PreviewRenderer {
  readonly backend = 'canvas2d' as const;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private scene: PreviewScene;
  private view: PreviewView = { yaw: 0, pitch: (68 * Math.PI) / 180, dist: 380, selectedId: null };
  private lightAz = 25;
  private lightEl = 58;
  private lightTemp: PreviewScene['lightTemp'] = 'd65';
  private lacquer: PreviewScene['lacquer'] = 'black';
  private ro: ResizeObserver | null = null;
  private dpr = 1;
  private cssW = 800;
  private cssH = 600;
  private lastVp: Mat4 = mat4Identity();
  private lastInv: Mat4 = mat4Identity();
  private worldPolys: Array<{ id: string; poly: P[] }> = [];
  private center: P = { x: 0, y: 0 };
  private triangles = 0;
  private disposed = false;
  private stats: RendererStats;

  constructor(canvas: HTMLCanvasElement, scene: PreviewScene) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas2D 不可用');
    this.ctx = ctx;
    this.scene = scene;
    this.lacquer = scene.lacquer;
    this.lightTemp = scene.lightTemp;
    this.lightAz = scene.lightAzDeg;
    this.lightEl = scene.lightElDeg;
    this.stats = { backend: 'canvas2d', pieces: scene.pattern.pieces.length, triangles: 0, drawCalls: 1 };
    this.rebuildPolys();
    this.resize();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
  }

  private rebuildPolys(): void {
    const { pattern, assignments } = this.scene;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of pattern.pieces) for (const q of p.polygon) {
      minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x);
      minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
    }
    this.center = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
    this.worldPolys = pattern.pieces.map((p) => {
      const a = assignments[p.id];
      const t = transformPolygon(p.polygon, p.centroid, a?.rotation ?? 0, a?.flip ?? false);
      return { id: p.id, poly: t.map((q) => ({ x: q.x - this.center.x, y: q.y - this.center.y })) };
    });
    this.triangles = pattern.pieces.reduce((s, p) => s + p.polygon.length, 0);
    this.stats = { ...this.stats, pieces: pattern.pieces.length, triangles: this.triangles };
  }

  setScene(scene: PreviewScene): void {
    this.scene = scene;
    this.lacquer = scene.lacquer;
    this.lightTemp = scene.lightTemp;
    this.lightAz = scene.lightAzDeg;
    this.lightEl = scene.lightElDeg;
    this.rebuildPolys();
  }
  setView(v: PreviewView): void { this.view = { ...v }; }
  setLight(az: number, el: number, temp: PreviewScene['lightTemp']): void {
    this.lightAz = az; this.lightEl = el; this.lightTemp = temp;
  }
  setLacquer(k: PreviewScene['lacquer']): void { this.lacquer = k; }
  setQuality(): void { /* Canvas2D 兜底忽略质量档 */ }

  resize(): void {
    if (this.disposed) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.cssW = this.canvas.clientWidth || this.canvas.parentElement?.clientWidth || 800;
    this.cssH = this.canvas.clientHeight || this.canvas.parentElement?.clientHeight || 600;
    this.canvas.width = Math.round(this.cssW * this.dpr);
    this.canvas.height = Math.round(this.cssH * this.dpr);
  }

  private project(p: P, z: number): [number, number] {
    const c = mat4Transform(this.lastVp, p.x, p.y, z, 1);
    const ndcX = c[0] / c[3];
    const ndcY = c[1] / c[3];
    return [((ndcX * 0.5 + 0.5) * this.cssW), ((-ndcY * 0.5 + 0.5) * this.cssH)];
  }

  render(_time: number): void {
    if (this.disposed) return;
    const ctx = this.ctx;
    const eye = cameraEye(this.view);
    const proj = mat4Perspective(FOV, this.cssW / this.cssH, 1, 4000);
    const vm = mat4LookAt(eye, [0, 0, 0], [0, 0, 1]);
    const vp = mat4Multiply(proj, vm);
    this.lastVp = vp;
    this.lastInv = mat4Invert(vp);

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    // 背景
    const bg = ctx.createRadialGradient(this.cssW / 2, this.cssH / 2, 40, this.cssW / 2, this.cssH / 2, Math.max(this.cssW, this.cssH) * 0.7);
    bg.addColorStop(0, '#1c1612');
    bg.addColorStop(1, '#0a0807');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, this.cssW, this.cssH);

    // 中心等效干涉角
    const V = [eye[0], eye[1], eye[2]] as [number, number, number];
    const vl = Math.hypot(V[0], V[1], V[2]) || 1;
    const Vn: [number, number, number] = [V[0] / vl, V[1] / vl, V[2] / vl];
    const L = lightDirection(this.lightAz, this.lightEl);
    let hx = Vn[0] + L[0], hy = Vn[1] + L[1], hz = Vn[2] + L[2];
    const hl = Math.hypot(hx, hy, hz) || 1;
    const cosT = Math.max(0.02, Math.min(1, hz / hl));
    const thetaDeg = (Math.acos(cosT) * 180) / Math.PI;

    // 漆底（圆角矩形近似：用所有片包围盒外扩）
    let hw = 0, hh = 0;
    for (const w of this.worldPolys) for (const q of w.poly) {
      hw = Math.max(hw, Math.abs(q.x)); hh = Math.max(hh, Math.abs(q.y));
    }
    hw += 16; hh += 16;
    const basePoly: P[] = [];
    const r = 16;
    const corners: Array<[number, number, number]> = [
      [hw - r, hh - r, 0], [-hw + r, hh - r, Math.PI / 2],
      [-hw + r, -hh + r, Math.PI], [hw - r, -hh + r, Math.PI * 1.5],
    ];
    for (const [cx, cy, a0] of corners) for (let i = 0; i <= 8; i++) {
      const a = a0 + (Math.PI / 2) * (i / 8);
      basePoly.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
    ctx.beginPath();
    basePoly.forEach((q, i) => {
      const [sx, sy] = this.project(q, Z_BASE);
      if (i === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
    });
    ctx.closePath();
    const lac = LACQUER_CSS[this.lacquer] ?? '#0c0908';
    const lg = ctx.createLinearGradient(0, 0, this.cssW, this.cssH);
    lg.addColorStop(0, lac);
    lg.addColorStop(1, '#000000');
    ctx.fillStyle = lg;
    ctx.fill();
    ctx.strokeStyle = 'rgba(216,178,106,0.25)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // 片
    const matById = new Map(this.scene.materials.map((m) => [m.id, m]));
    const colorCache = new Map<string, string>();
    for (let i = 0; i < this.worldPolys.length; i++) {
      const wp = this.worldPolys[i];
      const p = this.scene.pattern.pieces[i];
      const a = this.scene.assignments[p.id];
      const mat = (a && matById.get(a.materialId)) || this.scene.materials[0];
      const flip = a?.flip ?? false;
      const ck = `${mat.id}|${flip}|${Math.round(thetaDeg)}|${this.lightTemp}`;
      let hex = colorCache.get(ck);
      if (!hex) {
        hex = interferenceColor(mat, thetaDeg, flip, this.lightTemp).hex;
        colorCache.set(ck, hex);
      }
      ctx.beginPath();
      wp.poly.forEach((q, j) => {
        const [sx, sy] = this.project(q, Z_TOP);
        if (j === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
      });
      ctx.closePath();
      ctx.fillStyle = hex;
      ctx.fill();
      if (this.view.selectedId === p.id) {
        ctx.strokeStyle = '#ffd27a';
        ctx.lineWidth = 2.2;
      } else {
        ctx.strokeStyle = 'rgba(0,0,0,0.55)';
        ctx.lineWidth = 0.5;
      }
      ctx.stroke();
    }
  }

  pick(clientX: number, clientY: number): string | null {
    const rect = this.canvas.getBoundingClientRect();
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -(((clientY - rect.top) / rect.height) * 2 - 1);
    const ray = rayFromNdc(this.lastInv, ndcX, ndcY);
    if (Math.abs(ray.dir[2]) < 1e-6) return null;
    const t = (Z_TOP - ray.origin[2]) / ray.dir[2];
    if (t <= 0) return null;
    const x = ray.origin[0] + ray.dir[0] * t;
    const y = ray.origin[1] + ray.dir[1] * t;
    for (let i = this.worldPolys.length - 1; i >= 0; i--) {
      if (pointInPolygon({ x, y }, this.worldPolys[i].poly)) return this.worldPolys[i].id;
    }
    return null;
  }

  getStats(): RendererStats { return this.stats; }

  dispose(): void {
    this.disposed = true;
    this.ro?.disconnect();
  }
}

function mat4Identity(): Mat4 {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}
