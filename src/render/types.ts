// 虹彩预览渲染器的公共接口（WebGPU 主路径 / Canvas2D 兜底）
import type { Pattern, PlanAssignments, Material, LacquerKind, LightTemp, Quality } from '../types';

export interface PreviewScene {
  pattern: Pattern;
  assignments: PlanAssignments;
  materials: Material[];
  lacquer: LacquerKind;
  lightTemp: LightTemp;
  lightAzDeg: number;
  lightElDeg: number;
  quality: Quality;
}

export interface PreviewView {
  yaw: number;
  pitch: number;
  dist: number;
  selectedId: string | null;
}

export interface RendererStats {
  backend: 'webgpu' | 'canvas2d';
  pieces: number;
  triangles: number;
  drawCalls: number;
}

export interface PreviewRenderer {
  readonly backend: 'webgpu' | 'canvas2d';
  setScene(scene: PreviewScene): void;
  setView(view: PreviewView): void;
  setLight(azDeg: number, elDeg: number, temp: LightTemp): void;
  setLacquer(kind: LacquerKind): void;
  setQuality(q: Quality): void;
  resize(): void;
  render(timeSec: number): void;
  /** 客户端坐标拾取片 id */
  pick(clientX: number, clientY: number): string | null;
  getStats(): RendererStats;
  dispose(): void;
}
