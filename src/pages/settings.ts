// 页面 6：设置 —— 排片/渲染默认值、WebGPU 与 IndexedDB 状态、数据备份导入重置、物理模型说明
import { h, toast, confirmDialog, downloadText, readFileText } from '../lib/dom';
import { iconSvg } from '../lib/icons';
import type { PageCtx } from './ctx';
import type { Quality, LacquerKind, LightTemp } from '../types';

function settingSlider(
  label: string,
  min: number, max: number, step: number,
  value: number,
  onCommit: (v: number) => void,
  format: (v: number) => string = (v) => String(v),
): HTMLElement {
  const val = h('span', { class: 'val', text: format(value) });
  const input = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value) });
  input.addEventListener('input', () => { val.textContent = format(Number(input.value)); });
  input.addEventListener('change', () => onCommit(Number(input.value)));
  return h('div', { class: 'field' }, h('label', null, h('span', { text: label }), val), input);
}

export function mountSettings(root: HTMLElement, ctx: PageCtx): () => void {
  let gpuInfo = '检测中…';
  let storageInfo = '—';

  async function probeSystem(): Promise<void> {
    try {
      const gpu = (navigator as unknown as { gpu?: { requestAdapter: () => Promise<any>; getPreferredCanvasFormat: () => string } }).gpu;
      if (!gpu) {
        gpuInfo = 'navigator.gpu 不存在：预览将使用 Canvas2D 兼容渲染（CPU 薄膜干涉配色）。';
      } else {
        const adapter = await gpu.requestAdapter();
        if (!adapter) gpuInfo = 'WebGPU 可用但未获取到 adapter。';
        else {
          const info = adapter.info;
          gpuInfo = info
            ? `WebGPU 可用\nvendor: ${info.vendor ?? '?'} | architecture: ${info.architecture ?? '?'}\ndevice: ${info.device ?? '?'}\ndescription: ${info.description ?? ''}\ncanvas format: ${gpu.getPreferredCanvasFormat()}`
            : `WebGPU 可用（adapter 获取成功；adapter.info 不可用）\ncanvas format: ${gpu.getPreferredCanvasFormat()}`;
        }
      }
    } catch (e) {
      gpuInfo = `WebGPU 探测失败：${e instanceof Error ? e.message : String(e)}`;
    }
    try {
      if (navigator.storage?.estimate) {
        const est = await navigator.storage.estimate();
        storageInfo = `IndexedDB 已用约 ${((est.usage ?? 0) / 1024).toFixed(0)} KB / 配额约 ${((est.quota ?? 0) / 1024 / 1024).toFixed(0)} MB`;
      } else storageInfo = 'StorageManager 不可用';
    } catch { storageInfo = '存储估算不可用'; }
    const el1 = document.getElementById('gpu-info');
    if (el1) el1.textContent = gpuInfo;
    const el2 = document.getElementById('storage-info');
    if (el2) el2.textContent = storageInfo;
  }
  void probeSystem();

  const render = (): void => {
    const s = ctx.store.data.settings;
    const counts = {
      materials: ctx.store.data.materials.length,
      patterns: ctx.store.data.patterns.length,
      plans: ctx.store.data.plans.length,
      logs: ctx.store.data.logs.length,
      pieces: ctx.store.data.patterns.reduce((a, p) => a + p.pieces.length, 0),
    };

    // 数据管理
    const fileInput = h('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' } }) as HTMLInputElement;
    fileInput.addEventListener('change', async () => {
      const f = fileInput.files?.[0];
      if (!f) return;
      try {
        const text = await readFileText(f);
        const r = await ctx.store.importJson(text);
        if (r.ok) toast('数据导入成功', 'success');
        else toast(`导入失败：${r.error}`, 'error', 5000);
      } catch (e) {
        toast(`读取文件失败：${e instanceof Error ? e.message : String(e)}`, 'error');
      }
    });

    const dataCard = h('div', { class: 'card setting-card' },
      h('h3', { html: `${iconSvg('save', 17)} 数据管理（IndexedDB）` }),
      h('div', { class: 'kv-list' },
        h('div', null, `贝料 <code>${counts.materials}</code> · 纹样 <code>${counts.patterns}</code> · 切片总数 <code>${counts.pieces}</code>`),
        h('div', null, `排片方案 <code>${counts.plans}</code> · 库存流水 <code>${counts.logs}</code>`),
        h('div', { id: 'storage-info', text: storageInfo }),
      ),
      h('div', { class: 'data-actions', style: { marginTop: '14px' } },
        h('button', {
          class: 'btn',
          onclick: () => { downloadText(`螺钿系统数据备份-${new Date().toISOString().slice(0, 10)}.json`, ctx.store.exportJson(), 'application/json'); toast('已导出全部数据 JSON', 'success'); },
          html: `${iconSvg('download', 15)} 导出全部数据`,
        }),
        h('button', { class: 'btn', onclick: () => fileInput.click(), html: `${iconSvg('upload', 15)} 导入 JSON 备份` }, fileInput),
        h('button', {
          class: 'btn btn-danger',
          onclick: async () => {
            const ok = await confirmDialog('恢复内置测试数据', '将清空当前贝料/纹样/方案/流水并重新播种（176 个贝料、2 个纹样共 871 片、默认排片方案）。确定继续？', '重置并播种', true);
            if (ok) { await ctx.store.resetToSeed(); toast('已恢复内置测试数据', 'success'); }
          },
          html: `${iconSvg('refresh', 15)} 恢复内置测试数据`,
        }),
      ),
    );

    // 排片默认参数
    const arrangeCard = h('div', { class: 'card setting-card' },
      h('h3', { html: `${iconSvg('arrange', 17)} 排片默认参数` }),
      settingSlider('相邻片色差上限 ΔE76', 2, 20, 1, s.deltaECap, (v) => { void ctx.store.updateSettings({ deltaECap: v }); }),
      settingSlider('配色参考视角（相对法线）', 0, 60, 1, s.refAngleDeg, (v) => { void ctx.store.updateSettings({ refAngleDeg: v }); }),
      settingSlider('默认切割损耗率', 0.05, 0.5, 0.01, s.wasteRate, (v) => { void ctx.store.updateSettings({ wasteRate: v }); }, (v) => `${(v * 100).toFixed(0)}%`),
      settingSlider('SVG 自动拆片最大边长', 6, 40, 1, s.maxPieceMm, (v) => { void ctx.store.updateSettings({ maxPieceMm: v }); }, (v) => `${v} mm`),
      settingSlider('SVG 单位→mm 比例', 0.05, 2, 0.01, s.mmPerUnit, (v) => { void ctx.store.updateSettings({ mmPerUnit: v }); }, (v) => `${v}`),
    );

    // 预览默认
    const qualSeg = h('div', { class: 'seg' },
      ...(['high', 'balanced', 'low'] as Quality[]).map((q) =>
        h('button', {
          class: s.quality === q ? 'active' : '',
          onclick: () => void ctx.store.updateSettings({ quality: q }),
          text: q === 'high' ? '高画质（26 光谱样）' : q === 'balanced' ? '均衡（18 样）' : '流畅（12 样）',
        })));
    const lacSeg = h('div', { class: 'seg' },
      ...(['black', 'vermilion', 'clear'] as LacquerKind[]).map((k) =>
        h('button', {
          class: s.baseLacquer === k ? 'active' : '',
          onclick: () => void ctx.store.updateSettings({ baseLacquer: k }),
          text: k === 'black' ? '黑漆底' : k === 'vermilion' ? '朱漆底' : '透明漆底',
        })));
    const tempSeg = h('div', { class: 'seg' },
      ...(['d65', 'warm', 'cool'] as LightTemp[]).map((t) =>
        h('button', {
          class: s.lightTemp === t ? 'active' : '',
          onclick: () => void ctx.store.updateSettings({ lightTemp: t }),
          text: t === 'd65' ? 'D65' : t === 'warm' ? '暖光' : '冷光',
        })));
    const autoChk = h('input', { type: 'checkbox', checked: s.autoRotate });
    autoChk.addEventListener('change', () => void ctx.store.updateSettings({ autoRotate: autoChk.checked }));

    const previewCard = h('div', { class: 'card setting-card' },
      h('h3', { html: `${iconSvg('preview', 17)} 虹彩预览默认` }),
      h('label', { class: 'check-row' }, autoChk, h('span', { text: '进入预览后自动转动（方位+俯仰摆动）' })),
      settingSlider('自动转动速度', 0.05, 1.2, 0.05, s.rotateSpeed, (v) => void ctx.store.updateSettings({ rotateSpeed: v }), (v) => `${v.toFixed(2)} rad/s`),
      h('div', { class: 'field' }, h('label', { text: '默认漆底' }), lacSeg),
      h('div', { class: 'field' }, h('label', { text: '默认光源色温' }), tempSeg),
      h('div', { class: 'field' }, h('label', { text: '渲染质量' }), qualSeg),
      h('p', { style: { fontSize: '12px', color: 'var(--text-faint)', lineHeight: 1.8, marginTop: '6px' }, text: '质量档同时调整光谱采样数与分辨率缩放；三百片合并为单次绘制，高画质在独显上可稳定 60 FPS，可用预览页「性能自检」实测。' }),
    );

    // 系统状态
    const sysCard = h('div', { class: 'card setting-card' },
      h('h3', { html: `${iconSvg('settings', 17)} 渲染与存储状态` }),
      h('div', { class: 'webgpu-info', id: 'gpu-info', text: gpuInfo }),
      h('div', { class: 'kv-list', style: { marginTop: '12px' } },
        h('div', null, '技术栈：TypeScript + Vite + WebGPU（WGSL）+ IndexedDB，零运行时第三方依赖'),
        h('div', null, '物理模型：文石/有机质多层膜特征矩阵传递 + Fresnel + Airy 相干 + CIE 1931/D65 光谱积分'),
      ),
    );

    // 模型说明
    const modelCard = h('div', { class: 'card setting-card' },
      h('h3', { html: `${iconSvg('spark', 17)} 薄膜干涉着色说明` }),
      h('div', { style: { fontSize: '13px', lineHeight: 2, color: 'var(--text-dim)' } },
        h('p', { text: '贝母珍珠层由文石片层（n≈1.52–1.65）与有机质层（n≈1.38）交替构成。系统把「厚度 mm ÷ 层数」作为片层周期 d，在 WGSL 与 CPU 参考实现中使用同一套传递矩阵公式计算每层相干反射：' }),
        h('p', { style: { fontFamily: 'ui-monospace, Consolas, monospace', color: 'var(--gold-bright)', background: 'rgba(216,178,106,.08)', borderRadius: '8px', padding: '10px 12px', margin: '8px 0' }, text: 'δ = 2π·n·d·cosθt / λ；  Bragg: 2(nA·dA·cosθA + nO·dO·cosθO) = m·λ' }),
        h('p', { text: '视角/光源变化 → 半角等效入射角 θ 变化 → cosθt 减小 → 同一干涉级次峰波长蓝移，颜色随之改变。光谱反射率经 CIE 1931 2° 配色函数与 D65 光源在 380–780nm/5nm 网格积分到 XYZ→sRGB；排片色差使用 Lab ΔE76。自检脚本（npm run verify）验证主峰与公式误差 <2%、70° 蓝移约 90nm。' }),
        h('p', { style: { marginTop: '8px' }, text: '当浏览器不支持 WebGPU 时，预览自动回退到 Canvas2D + 同一 CPU 光学实现，功能与配色一致。' }),
      ),
    );

    root.innerHTML = '';
    root.append(h('div', { class: 'page' },
      h('div', { class: 'page-head' },
        h('div', null,
          h('h1', { class: 'page-title', html: `${iconSvg('settings', 22)} 设置` }),
          h('p', { class: 'page-desc', text: '所有方案与数据保存在浏览器 IndexedDB；设置即时生效于后续排片与预览。' }),
        ),
      ),
      h('div', { class: 'settings-grid' }, arrangeCard, previewCard, dataCard, sysCard, modelCard),
    ));
    // 异步探测结果回填（若节点已被重渲染替换则按 id 重新查找）
    void probeSystem();
  };

  render();
  const unsub = ctx.store.subscribe(render);
  return () => unsub();
}
