// WebGPU 虹彩渲染器：
//  - 全部贝片合并为单个顶点缓冲、单个 draw call（528 片 / 数万三角形）
//  - 每片参数（薄膜 d/折射率/层数/纹理/本体色/翻面）存 storage buffer
//  - WGSL 内实现传递矩阵薄膜干涉 + CIE 光谱积分（见 shader.ts）
//  - 漆底单独一个 draw call；不支持 WebGPU 时由工厂回退 Canvas2D
/* eslint-disable @typescript-eslint/no-explicit-any */
import { pieceShaderSource, baseShaderSource, GPU_SAMPLES, GPU_RES_SCALE, GPU_DPR_CAP } from './shader';
import { CMF_Y, D65_SPD } from '../core/cmfData';
import { triangulate, transformPolygon, pointInPolygon, type P } from '../core/geometry';
import { hexToLinearRgb, lightTintLinear, clamp01 } from '../core/optics';
import {
  mat4Identity,
  mat4Perspective,
  mat4LookAt,
  mat4Multiply,
  mat4Invert,
  cameraEye,
  lightDirection,
  rayFromNdc,
  type Mat4,
} from '../lib/math3d';
import type { PreviewRenderer, PreviewScene, PreviewView, RendererStats } from '../render/types';
import type { LacquerKind, Quality } from '../types';

const Z_TOP = 0.6;
const Z_BOT = 0.0;
const Z_BASE = -0.4;
const FOV = (42 * Math.PI) / 180;

const LACQUER_LINEAR: Record<LacquerKind, [number, number, number]> = {
  black: hexToLinearRgb('#0b0807'),
  vermilion: hexToLinearRgb('#b3231a'),
  clear: hexToLinearRgb('#c98a3d'),
};
const LACQUER_KIND: Record<LacquerKind, number> = { black: 0, vermilion: 1, clear: 2 };

function tableSample(arr: readonly number[], wl: number): number {
  const t = Math.max(0, Math.min(80, (wl - 380) / 5));
  const i = Math.floor(t);
  const f = t - i;
  return arr[i] * (1 - f) + arr[Math.min(80, i + 1)] * f;
}

function gpuWhiteY(samples: number): number {
  const dlam = 400 / (samples - 1);
  let y = 0;
  for (let i = 0; i < samples; i++) {
    const wl = 380 + (400 * i) / (samples - 1);
    y += tableSample(CMF_Y, wl) * tableSample(D65_SPD, wl) * dlam;
  }
  return y;
}

interface BuiltMesh {
  verts: Float32Array; // stride 10
  vertexCount: number;
  params: Float32Array; // per piece 16 floats
  pieceCount: number;
  triangles: number;
  worldPolys: Array<{ id: string; poly: P[] }>;
  center: P;
  baseVerts: Float32Array; // stride 6
  baseVertexCount: number;
  baseTriangles: number;
}

function roundedRectPoly(hw: number, hh: number, r: number, seg = 8): P[] {
  const pts: P[] = [];
  const corners: Array<[number, number, number]> = [
    [hw - r, hh - r, 0],
    [-hw + r, hh - r, Math.PI / 2],
    [-hw + r, -hh + r, Math.PI],
    [hw - r, -hh + r, (3 * Math.PI) / 2],
  ];
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= seg; i++) {
      const a = a0 + (Math.PI / 2) * (i / seg);
      pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
  }
  return pts;
}

function buildMesh(scene: PreviewScene): BuiltMesh {
  const { pattern, assignments, materials } = scene;
  const matById = new Map(materials.map((m) => [m.id, m]));

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pattern.pieces) {
    for (const q of p.polygon) {
      if (q.x < minX) minX = q.x;
      if (q.y < minY) minY = q.y;
      if (q.x > maxX) maxX = q.x;
      if (q.y > maxY) maxY = q.y;
    }
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  const verts: number[] = [];
  const params = new Float32Array(pattern.pieces.length * 16);
  const worldPolys: Array<{ id: string; poly: P[] }> = [];
  let triangles = 0;

  pattern.pieces.forEach((p, i) => {
    const a = assignments[p.id];
    const mat = (a && matById.get(a.materialId)) || materials[0];
    const rot = a?.rotation ?? 0;
    const flip = a?.flip ?? false;
    const tpoly = transformPolygon(p.polygon, p.centroid, rot, flip);
    const world = tpoly.map((q) => ({ x: q.x - cx, y: q.y - cy }));
    worldPolys.push({ id: p.id, poly: world });

    const dPeriod = (mat.thicknessMm * 1e6) / Math.max(1, mat.layers);
    const periodCount = Math.max(4, Math.min(16, Math.round(mat.layers / 80)));
    const body = hexToLinearRgb(mat.bodyColor);
    const po = i * 16;
    params[po + 0] = dPeriod;
    params[po + 1] = mat.nFilm;
    params[po + 2] = 1.38;
    params[po + 3] = mat.nSub;
    params[po + 4] = clamp01(mat.iridStrength);
    params[po + 5] = mat.grainSpacingMm;
    params[po + 6] = p.flowAngle;
    params[po + 7] = periodCount;
    params[po + 8] = flip ? 1 : 0;
    params[po + 9] = 0;
    params[po + 10] = 0;
    params[po + 11] = 0;
    params[po + 12] = body[0];
    params[po + 13] = body[1];
    params[po + 14] = body[2];
    params[po + 15] = 0;

    const pushV = (wx: number, wy: number, z: number, cxx: number, cyy: number, nx: number, ny: number, nz: number, face: number) => {
      verts.push(wx, wy, z, cxx, cyy, nx, ny, nz, face, i);
    };

    // 顶面三角化（canonical 索引）
    const idx = triangulate(p.polygon);
    for (let t = 0; t + 2 < idx.length; t += 3) {
      for (const vi of [idx[t], idx[t + 1], idx[t + 2]]) {
        const q = p.polygon[vi];
        const w = world[vi];
        pushV(w.x, w.y, Z_TOP, q.x - p.centroid.x, q.y - p.centroid.y, 0, 0, 1, 0);
      }
      triangles++;
    }

    // 侧壁
    const n = p.polygon.length;
    const areaSign = (() => {
      let s = 0;
      for (let j = 0; j < n; j++) {
        const a1 = tpoly[j], b1 = tpoly[(j + 1) % n];
        s += a1.x * b1.y - b1.x * a1.y;
      }
      return s >= 0 ? 1 : -1;
    })();
    for (let j = 0; j < n; j++) {
      const j2 = (j + 1) % n;
      const A = tpoly[j], B = tpoly[j2];
      const dx = B.x - A.x, dy = B.y - A.y;
      const len = Math.hypot(dx, dy) || 1;
      let nx = (dy / len) * areaSign;
      let ny = (-dx / len) * areaSign;
      const Ac = p.polygon[j], Bc = p.polygon[j2];
      const Ax = A.x - cx, Ay = A.y - cy;
      const Bx = B.x - cx, By = B.y - cy;
      // 两个三角形：At Bt Bb / At Bb Ab
      pushV(Ax, Ay, Z_TOP, Ac.x - p.centroid.x, Ac.y - p.centroid.y, nx, ny, 0, 1);
      pushV(Bx, By, Z_TOP, Bc.x - p.centroid.x, Bc.y - p.centroid.y, nx, ny, 0, 1);
      pushV(Bx, By, Z_BOT, Bc.x - p.centroid.x, Bc.y - p.centroid.y, nx, ny, 0, 1);
      pushV(Ax, Ay, Z_TOP, Ac.x - p.centroid.x, Ac.y - p.centroid.y, nx, ny, 0, 1);
      pushV(Bx, By, Z_BOT, Bc.x - p.centroid.x, Bc.y - p.centroid.y, nx, ny, 0, 1);
      pushV(Ax, Ay, Z_BOT, Ac.x - p.centroid.x, Ac.y - p.centroid.y, nx, ny, 0, 1);
      triangles += 2;
    }
  });

  // 漆底圆角板
  const bw = (maxX - minX) / 2 + 16;
  const bh = (maxY - minY) / 2 + 16;
  const basePoly = roundedRectPoly(bw, bh, 16);
  const baseIdx = triangulate(basePoly);
  const baseVerts: number[] = [];
  let baseTriangles = 0;
  for (let t = 0; t + 2 < baseIdx.length; t += 3) {
    for (const vi of [baseIdx[t], baseIdx[t + 1], baseIdx[t + 2]]) {
      const q = basePoly[vi];
      baseVerts.push(q.x, q.y, Z_BASE, 0, 0, 1);
    }
    baseTriangles++;
  }

  return {
    verts: new Float32Array(verts),
    vertexCount: verts.length / 10,
    params,
    pieceCount: pattern.pieces.length,
    triangles,
    worldPolys,
    center: { x: cx, y: cy },
    baseVerts: new Float32Array(baseVerts),
    baseVertexCount: baseVerts.length / 6,
    baseTriangles,
  };
}

export class WebGPURenderer implements PreviewRenderer {
  readonly backend = 'webgpu' as const;
  private canvas: HTMLCanvasElement;
  private device: any;
  private context: any = null;
  private format: string;
  private quality: Quality;
  private scene: PreviewScene;
  private view: PreviewView = { yaw: 0, pitch: (68 * Math.PI) / 180, dist: 380, selectedId: null };
  private lightAz = 25;
  private lightEl = 58;
  private lightTemp: PreviewScene['lightTemp'] = 'd65';
  private lacquer: LacquerKind = 'black';
  private time = 0;

  private uniformBuf: any;
  private pieceBuf: any;
  private pieceVB: any;
  private baseVB: any;
  private depthTex: any;
  private depthView: any;
  private piecePipeline: any;
  private basePipeline: any;
  private bindGroup: any;
  private bgl: any;
  private uniformData = new Float32Array(40);
  private mesh: BuiltMesh | null = null;
  private ro: ResizeObserver | null = null;
  private lastVp: Mat4 = mat4Identity();
  private lastInv: Mat4 = mat4Identity();
  private stats: RendererStats = { backend: 'webgpu', pieces: 0, triangles: 0, drawCalls: 2 };
  private disposed = false;

  private constructor(canvas: HTMLCanvasElement, scene: PreviewScene, device: any, format: string) {
    this.canvas = canvas;
    this.scene = scene;
    this.device = device;
    this.format = format;
    this.quality = scene.quality;
    this.lacquer = scene.lacquer;
    this.lightTemp = scene.lightTemp;
    this.lightAz = scene.lightAzDeg;
    this.lightEl = scene.lightElDeg;
    this.view.selectedId = null;
  }

  attachContext(context: any): void {
    this.context = context;
  }

  static async create(canvas: HTMLCanvasElement, scene: PreviewScene): Promise<WebGPURenderer | null> {
    try {
      const gpu = (navigator as any).gpu;
      if (!gpu) {
        console.warn('[WebGPU] navigator.gpu 不可用，回退 Canvas2D');
        return null;
      }
      const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) {
        console.warn('[WebGPU] 未请求到 adapter，回退 Canvas2D');
        return null;
      }
      const device = await adapter.requestDevice();
      device.addEventListener?.('uncapturederror', (e: any) => {
        console.error('[WebGPU] uncaptured error', e.error ?? e);
      });
      const format = gpu.getPreferredCanvasFormat();
      const r = new WebGPURenderer(canvas, scene, device, format);
      // 先编译管线/上传几何（不触碰 canvas 上下文）；若 WGSL 编译失败，
      // canvas 尚未被 webgpu 上下文占用，工厂仍可回退 Canvas2D。
      await r.init();
      const context = canvas.getContext('webgpu') as unknown as any;
      if (!context) {
        console.warn('[WebGPU] canvas getContext("webgpu") 失败，回退 Canvas2D');
        r.dispose();
        return null;
      }
      context.configure({ device, format, alphaMode: 'opaque' });
      r.attachContext(context);
      return r;
    } catch (e) {
      console.warn('[WebGPU] 初始化失败，回退 Canvas2D', e);
      return null;
    }
  }

  private async init(): Promise<void> {
    const d = this.device;
    const pieceModule = d.createShaderModule({ code: pieceShaderSource(this.quality) });
    const baseModule = d.createShaderModule({ code: baseShaderSource() });

    this.bgl = d.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: 3 /* VERTEX|FRAGMENT */, buffer: { type: 'uniform' } },
        { binding: 1, visibility: 2 /* FRAGMENT */, buffer: { type: 'read-only-storage' } },
      ],
    });
    const layout = d.createPipelineLayout({ bindGroupLayouts: [this.bgl] });

    this.piecePipeline = await d.createRenderPipelineAsync({
      layout,
      vertex: {
        module: pieceModule,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: 40,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x2' },
              { shaderLocation: 2, offset: 20, format: 'float32x3' },
              { shaderLocation: 3, offset: 32, format: 'float32' },
              { shaderLocation: 4, offset: 36, format: 'float32' },
            ],
          },
        ],
      },
      fragment: { module: pieceModule, entryPoint: 'fs_main', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    });

    this.basePipeline = await d.createRenderPipelineAsync({
      layout,
      vertex: {
        module: baseModule,
        entryPoint: 'bvs',
        buffers: [
          {
            arrayStride: 24,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
            ],
          },
        ],
      },
      fragment: { module: baseModule, entryPoint: 'bfs', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    });

    this.uniformBuf = d.createBuffer({ size: 160, usage: 0x40 /* UNIFORM */ | 0x08 /* COPY_DST */ });
    this.bindGroup = d.createBindGroup({
      layout: this.bgl,
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: { buffer: this.pieceBuf ?? d.createBuffer({ size: 64, usage: 0x80 /* STORAGE */ | 0x08 }) } },
      ],
    });

    this.uploadScene();
    this.resize();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.canvas);
  }

  private uploadScene(): void {
    const d = this.device;
    const mesh = buildMesh(this.scene);
    this.mesh = mesh;
    this.pieceVB = d.createBuffer({ size: mesh.verts.byteLength, usage: 0x20 /* VERTEX */ | 0x08 });
    d.queue.writeBuffer(this.pieceVB, 0, mesh.verts);
    this.pieceBuf = d.createBuffer({ size: Math.max(64, mesh.params.byteLength), usage: 0x80 | 0x08 });
    d.queue.writeBuffer(this.pieceBuf, 0, mesh.params);
    this.baseVB = d.createBuffer({ size: mesh.baseVerts.byteLength, usage: 0x20 | 0x08 });
    d.queue.writeBuffer(this.baseVB, 0, mesh.baseVerts);
    // 重建绑定组以绑定真实 pieceBuf
    this.bindGroup = d.createBindGroup({
      layout: this.bgl,
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: { buffer: this.pieceBuf } },
      ],
    });
    this.stats = {
      backend: 'webgpu',
      pieces: mesh.pieceCount,
      triangles: mesh.triangles + mesh.baseTriangles,
      drawCalls: 2,
    };
  }

  setScene(scene: PreviewScene): void {
    this.scene = scene;
    this.quality = scene.quality;
    this.lacquer = scene.lacquer;
    this.lightTemp = scene.lightTemp;
    this.lightAz = scene.lightAzDeg;
    this.lightEl = scene.lightElDeg;
    if (this.device) this.uploadScene();
  }

  setView(v: PreviewView): void {
    this.view = { ...v };
  }

  setLight(azDeg: number, elDeg: number, temp: PreviewScene['lightTemp']): void {
    this.lightAz = azDeg;
    this.lightEl = elDeg;
    this.lightTemp = temp;
  }

  setLacquer(k: LacquerKind): void {
    this.lacquer = k;
  }

  setQuality(q: Quality): void {
    if (q === this.quality) return;
    this.quality = q;
    // 简单处理：重建着色器代价大，质量档主要影响分辨率缩放（samples 仅在重建后生效）
    this.resize();
  }

  resize(): void {
    if (this.disposed || !this.device) return;
    const dpr = Math.min(window.devicePixelRatio || 1, GPU_DPR_CAP[this.quality]);
    const scale = GPU_RES_SCALE[this.quality] * dpr;
    const cw = this.canvas.clientWidth || this.canvas.parentElement?.clientWidth || 800;
    const ch = this.canvas.clientHeight || this.canvas.parentElement?.clientHeight || 600;
    const w = Math.max(2, Math.round(cw * scale));
    const h = Math.max(2, Math.round(ch * scale));
    if (this.canvas.width !== w || this.canvas.height !== h || !this.depthTex) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.depthTex?.destroy?.();
      this.depthTex = this.device.createTexture({
        size: [w, h, 1],
        format: 'depth24plus',
        usage: 0x10 /* RENDER_ATTACHMENT */,
      });
      this.depthView = this.depthTex.createView();
    }
  }

  render(timeSec: number): void {
    if (this.disposed || !this.mesh) return;
    this.time = timeSec;
    const d = this.device;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const eye = cameraEye(this.view);
    const proj = mat4Perspective(FOV, w / h, 1, 4000);
    const vm = mat4LookAt(eye, [0, 0, 0], [0, 0, 1]);
    const vp = mat4Multiply(proj, vm);
    this.lastVp = vp;
    this.lastInv = mat4Invert(vp);

    const uf = this.uniformData;
    uf.set(vp, 0);
    uf[16] = eye[0]; uf[17] = eye[1]; uf[18] = eye[2]; uf[19] = 0;
    const L = lightDirection(this.lightAz, this.lightEl);
    uf[20] = L[0]; uf[21] = L[1]; uf[22] = L[2]; uf[23] = 1;
    const bc = LACQUER_LINEAR[this.lacquer];
    uf[24] = bc[0]; uf[25] = bc[1]; uf[26] = bc[2]; uf[27] = LACQUER_KIND[this.lacquer];
    const selIdx = this.view.selectedId
      ? this.mesh.worldPolys.findIndex((x) => x.id === this.view.selectedId)
      : -1;
    uf[28] = timeSec;
    uf[29] = selIdx;
    uf[30] = GPU_SAMPLES[this.quality];
    uf[31] = 1.0;
    const tint = lightTintLinear(this.lightTemp);
    uf[32] = tint[0]; uf[33] = tint[1]; uf[34] = tint[2]; uf[35] = 1;
    uf[36] = gpuWhiteY(GPU_SAMPLES[this.quality]);
    uf[37] = 380; uf[38] = 780; uf[39] = 0;
    d.queue.writeBuffer(this.uniformBuf, 0, uf);

    const encoder = d.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.context.getCurrentTexture().createView(),
          clearValue: { r: 0.05, g: 0.042, b: 0.036, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: { view: this.depthView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
    });
    pass.setPipeline(this.basePipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.setVertexBuffer(0, this.baseVB);
    pass.draw(this.mesh.baseVertexCount);
    pass.setPipeline(this.piecePipeline);
    pass.setVertexBuffer(0, this.pieceVB);
    pass.draw(this.mesh.vertexCount);
    pass.end();
    d.queue.submit([encoder.finish()]);
  }

  pick(clientX: number, clientY: number): string | null {
    if (!this.mesh) return null;
    const rect = this.canvas.getBoundingClientRect();
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -(((clientY - rect.top) / rect.height) * 2 - 1);
    const ray = rayFromNdc(this.lastInv, ndcX, ndcY);
    if (Math.abs(ray.dir[2]) < 1e-6) return null;
    const t = (Z_TOP - ray.origin[2]) / ray.dir[2];
    if (t <= 0) return null;
    const x = ray.origin[0] + ray.dir[0] * t;
    const y = ray.origin[1] + ray.dir[1] * t;
    for (let i = this.mesh.worldPolys.length - 1; i >= 0; i--) {
      if (pointInPolygon({ x, y }, this.mesh.worldPolys[i].poly)) return this.mesh.worldPolys[i].id;
    }
    return null;
  }

  getStats(): RendererStats {
    return this.stats;
  }

  dispose(): void {
    this.disposed = true;
    this.ro?.disconnect();
    try {
      this.device?.destroy?.();
    } catch {
      /* ignore */
    }
  }
}

// 供工厂判断
export function webgpuAvailable(): boolean {
  return typeof navigator !== 'undefined' && !!(navigator as any).gpu;
}
