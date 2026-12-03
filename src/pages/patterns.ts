// 页面 2：纹样 —— 内置纹样卡片 + SVG 导入 → 自动拆成可切小片
import { h, clear, toast, modal, confirmDialog, downloadText, readFileText, fmtTime } from '../lib/dom';
import { iconSvg } from '../lib/icons';
import type { PageCtx } from './ctx';
import type { Pattern } from '../types';
import { parseSvgToShapes, svgDataUrl } from '../core/svgImport';
import { shapesToPieces } from '../core/geometry';

function importModal(ctx: PageCtx): void {
  const s = ctx.store.data.settings;
  let svgText = '';
  let parsed: ReturnType<typeof parseSvgToShapes> | null = null;
  let fileName = 'imported.svg';

  const targetW = h('input', { class: 'input', type: 'number', min: '20', step: '10', value: '240' });
  const maxPiece = h('input', { class: 'input', type: 'number', min: '3', step: '1', value: String(s.maxPieceMm ?? 15) });
  const status = h('div', { class: 'card card-pad', style: { marginTop: '12px', padding: '12px 14px', display: 'none' } });
  const thumb = h('img', { alt: 'SVG 预览', style: { maxWidth: '100%', maxHeight: '150px', margin: '0 auto', display: 'block' } });

  const refresh = (): void => {
    status.style.display = 'block';
    status.innerHTML = '';
    if (!svgText.trim()) {
      status.append(h('span', { class: 'empty-hint', text: '请选择或粘贴 SVG 内容' }));
      return;
    }
    try {
      const tw = Number(targetW.value) || undefined;
      const mm = Number(maxPiece.value) || 15;
      parsed = parseSvgToShapes(svgText, { targetWidthMm: tw, mmPerUnit: tw ? undefined : (s.mmPerUnit ?? 1) });
      const pieces = shapesToPieces('preview', parsed.shapes, mm, 'PV');
      thumb.src = svgDataUrl(svgText);
      status.append(
        h('div', { style: { display: 'flex', gap: '18px', alignItems: 'center', flexWrap: 'wrap' } },
          h('div', { style: { flex: '0 0 180px' } }, thumb),
          h('div', { style: { flex: '1', minWidth: '200px', lineHeight: '2' } },
            h('div', null, '画布尺寸：', h('b', { text: `${parsed.widthMm.toFixed(1)} × ${parsed.heightMm.toFixed(1)} mm` })),
            h('div', null, 'SVG 图元（含填充）：', h('b', { text: String(parsed.shapes.length) })),
            h('div', null, '自动拆片后：', h('b', { style: { color: 'var(--gold-bright)' }, text: `${pieces.length} 片` })),
            pieces.length >= 300 ? h('span', { class: 'badge badge-ok', text: '≥300 片，可做性能验证' }) : h('span', { class: 'badge badge-dim', text: '可继续导入，片数偏少可调小最大边长' }),
          ),
        ),
      );
    } catch (e) {
      parsed = null;
      status.append(h('div', { style: { color: 'var(--err)', lineHeight: '1.8' }, text: `SVG 解析失败：${e instanceof Error ? e.message : String(e)}` }));
    }
  };

  const fileInput = h('input', { type: 'file', accept: '.svg,image/svg+xml', style: { display: 'none' } }) as HTMLInputElement;
  const drop = h('div', {
    class: 'import-drop',
    onclick: () => fileInput.click(),
    ondragover: (e: DragEvent) => { e.preventDefault(); drop.classList.add('drag'); },
    ondragleave: () => drop.classList.remove('drag'),
    ondrop: async (e: DragEvent) => {
      e.preventDefault();
      drop.classList.remove('drag');
      const f = e.dataTransfer?.files?.[0];
      if (f) await loadFile(f);
    },
  }, h('span', { class: 'big', html: iconSvg('upload', 34) }),
    h('div', { style: { fontSize: '14px', color: 'var(--text)' }, text: '点击选择 / 拖拽 SVG 到此处' }),
    h('div', { style: { fontSize: '12px', marginTop: '6px' }, text: '支持 path / rect / circle / ellipse / polygon，贝片按最大边长自动拆分' }));

  async function loadFile(f: File): Promise<void> {
    fileName = f.name;
    svgText = await readFileText(f);
    pasteArea.value = svgText.slice(0, 200000);
    refresh();
    toast(`已读取 ${f.name}`, 'info');
  }
  fileInput.addEventListener('change', () => { const f = fileInput.files?.[0]; if (f) void loadFile(f); });

  const pasteArea = h('textarea', { class: 'input', placeholder: '或直接粘贴 SVG 源码…', oninput: (e: Event) => { svgText = (e.target as HTMLTextAreaElement).value; refresh(); } });
  targetW.addEventListener('input', refresh);
  maxPiece.addEventListener('input', refresh);

  const mdl = modal({
    title: '导入 SVG 纹样并自动拆片',
    width: 760,
    body: h('div', null,
      drop,
      fileInput,
      h('div', { style: { margin: '14px 0 6px', fontSize: '12.5px', color: 'var(--text-dim)' }, text: '或粘贴 SVG 源码：' }),
      pasteArea,
      h('div', { class: 'form-grid-2', style: { marginTop: '12px' } },
        h('div', { class: 'field', style: { marginBottom: '0' } }, h('label', { text: '目标纹样宽度 mm（自动换算单位）' }), targetW),
        h('div', { class: 'field', style: { marginBottom: '0' } }, h('label', { text: '单片最大边长 mm' }), maxPiece),
      ),
      status,
    ),
    footer: [
      h('button', { class: 'btn btn-ghost', onclick: () => mdl.close() }, '取消'),
      h('button', {
        class: 'btn btn-gold',
        onclick: async () => {
          if (!parsed || parsed.shapes.length === 0) { toast('请先导入并成功解析 SVG', 'warn'); return; }
          const mm = Number(maxPiece.value) || 15;
          const tw = Number(targetW.value) || undefined;
          const id = `pat-user-${Date.now().toString(36)}`;
          const pieces = shapesToPieces(id, parsed.shapes, mm, 'UP');
          const name = fileName.replace(/\.svg$/i, '') || '导入纹样';
          const p: Pattern = {
            id,
            name: name.slice(0, 40),
            desc: `SVG 导入 · ${parsed.shapes.length} 图元 · 拆出 ${pieces.length} 片 · ${parsed.widthMm.toFixed(0)}×${parsed.heightMm.toFixed(0)}mm`,
            svg: svgText,
            widthMm: parsed.widthMm,
            heightMm: parsed.heightMm,
            pieces,
            importOpts: { targetWidthMm: tw, mmPerUnit: tw ? undefined : (s.mmPerUnit ?? 1), maxPieceMm: mm },
            createdAt: Date.now(),
          };
          await ctx.store.savePattern(p);
          mdl.close();
          toast(`纹样「${p.name}」已保存，共 ${pieces.length} 片`, 'success');
          ctx.navigate(`#/arrange/${id}`);
        },
      }, '保存并进入排片'),
    ],
  });
}

async function resplit(ctx: PageCtx, p: Pattern): Promise<void> {
  try {
    const opts = p.importOpts ?? {};
    const parsed = parseSvgToShapes(p.svg, {
      targetWidthMm: opts.targetWidthMm,
      mmPerUnit: opts.mmPerUnit ?? ctx.store.data.settings.mmPerUnit ?? 1,
    });
    const maxMm = opts.maxPieceMm ?? ctx.store.data.settings.maxPieceMm ?? 15;
    const pieces = shapesToPieces(p.id, parsed.shapes, maxMm, p.pieces[0]?.code?.slice(0, 2) ?? 'LD');
    p.pieces = pieces;
    p.widthMm = parsed.widthMm;
    p.heightMm = parsed.heightMm;
    p.desc = `${p.builtin ? '内置纹样' : 'SVG 导入'} · ${parsed.shapes.length} 图元 · 拆出 ${pieces.length} 片 · ${parsed.widthMm.toFixed(0)}×${parsed.heightMm.toFixed(0)}mm`;
    await ctx.store.savePattern(p);
    toast(`已重新拆分：${pieces.length} 片（最大边长 ${maxMm}mm）`, 'success');
  } catch (e) {
    toast(`重新拆分失败：${e instanceof Error ? e.message : String(e)}`, 'error', 5000);
  }
}

export function mountPatterns(root: HTMLElement, ctx: PageCtx): () => void {
  const render = (): void => {
    const patterns = ctx.store.data.patterns;
    const cards = patterns.map((p) => {
      const thumb = h('img', { src: svgDataUrl(p.svg), alt: p.name, loading: 'lazy' });
      return h('div', { class: 'card pattern-card' },
        h('div', { class: 'pattern-thumb' }, thumb,
          h('span', { class: 'badge badge-gold pcount', text: `${p.pieces.length} 片` }),
        ),
        h('div', { class: 'pattern-body' },
          h('div', { class: 'pattern-name', text: p.name }),
          h('p', { class: 'pattern-desc', text: p.desc }),
          h('div', { class: 'pattern-meta' },
            h('span', { html: `${iconSvg('box', 13)} ${p.widthMm.toFixed(0)}×${p.heightMm.toFixed(0)} mm` }),
            h('span', { text: p.builtin ? '内置测试纹样' : 'SVG 导入' }),
            h('span', { text: fmtTime(p.createdAt) }),
          ),
          h('div', { class: 'pattern-actions' },
            h('button', { class: 'btn btn-sm btn-primary', onclick: () => ctx.navigate(`#/arrange/${p.id}`), html: `${iconSvg('arrange', 14)} 排片` }),
            h('button', { class: 'btn btn-sm', onclick: () => ctx.navigate(`#/preview/${p.id}`), html: `${iconSvg('preview', 14)} 预览` }),
            h('button', { class: 'btn btn-sm', onclick: () => ctx.navigate(`#/cutlist/${p.id}`), html: `${iconSvg('cutlist', 14)} 清单` }),
            h('button', { class: 'btn btn-sm btn-ghost', title: '按当前最大边长重新拆片', onclick: () => void resplit(ctx, p), html: iconSvg('refresh', 14) }),
            h('button', {
              class: 'btn btn-sm btn-ghost', title: '下载 SVG',
              onclick: () => { downloadText(`${p.id}.svg`, p.svg, 'image/svg+xml'); toast('SVG 已下载', 'success'); },
              html: iconSvg('download', 14),
            }),
            h('button', {
              class: 'btn btn-sm btn-danger', title: '删除纹样及其方案',
              onclick: async () => {
                const ok = await confirmDialog('删除纹样', `确定删除「${p.name}」及其排片方案？此操作不可撤销（可在设置中重新播种内置数据）。`, '删除', true);
                if (ok) { await ctx.store.deletePattern(p.id); toast('纹样已删除', 'success'); }
              },
              html: iconSvg('trash', 14),
            }),
          ),
        ),
      );
    });

    root.innerHTML = '';
    root.append(
      h('div', { class: 'page' },
        h('div', { class: 'page-head' },
          h('div', null,
            h('h1', { class: 'page-title', html: `${iconSvg('patterns', 22)} 纹样库` }),
            h('p', { class: 'page-desc', text: '内置两个三百片以上测试纹样（牡丹团花 500+ 片、缠枝莲 340+ 片）。导入任意 SVG 后自动展平曲线、按最大可切边长递归拆成小片，每片带轮廓、尺寸、纹理主轴与目标色。' }),
          ),
          h('div', { class: 'page-actions' },
            h('button', { class: 'btn btn-gold', onclick: () => importModal(ctx), html: `${iconSvg('upload', 16)} 导入 SVG 纹样` }),
          ),
        ),
        h('div', { class: 'pattern-grid' }, ...cards),
        patterns.length === 0
          ? h('div', { class: 'card card-pad empty-hint', style: { marginTop: '20px' }, text: '暂无纹样，点击右上角导入 SVG，或在设置中恢复内置测试数据。' })
          : null,
      ),
    );
  };

  render();
  const unsub = ctx.store.subscribe(render);
  return () => unsub();
}
