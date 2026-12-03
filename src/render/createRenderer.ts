// 渲染器工厂：优先 WebGPU（带超时），失败/超时则回退 Canvas2D
import { WebGPURenderer } from '../webgpu/renderer';
import { CanvasPreviewRenderer } from './canvasPreview';
import type { PreviewRenderer, PreviewScene } from './types';

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) { done = true; resolve(fallback); }
    }, ms);
    p.then(
      (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } },
      () => { if (!done) { done = true; clearTimeout(timer); resolve(fallback); } },
    );
  });
}

export async function createPreviewRenderer(
  canvas: HTMLCanvasElement,
  scene: PreviewScene,
): Promise<PreviewRenderer> {
  const wgpu = await withTimeout(WebGPURenderer.create(canvas, scene), 9000, null);
  if (wgpu) return wgpu;
  console.warn('[render] WebGPU 不可用或初始化超时，使用 Canvas2D 渲染器');
  return new CanvasPreviewRenderer(canvas, scene);
}
