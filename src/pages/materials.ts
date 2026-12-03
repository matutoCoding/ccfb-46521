// 页面 1：贝料库 —— 鲍鱼贝 / 夜光贝 / 珍珠母，厚度·层数·光学参数·库存
import { h, toast as toastFn, modal, confirmDialog, fmtAreaMm2, fmtTime } from '../lib/dom';
import { iconSvg } from '../lib/icons';
import type { PageCtx } from './ctx';
import { CATEGORY_META, type Material, type CategoryId } from '../types';
import { interferenceColor, angleSweep } from '../core/optics';

type CatFilter = 'all' | CategoryId;

function drawSwatch(canvas: HTMLCanvasElement, m: Material, refAngle: number): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const W = canvas.width;
  const H = canvas.height;
  const sweep = angleSweep(m, 70, 2);
  const grad = ctx.createLinearGradient(0, 0, W, 0);
  sweep.forEach((s, i) => grad.addColorStop(i / (sweep.length - 1), s.hex));
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);
  // 纹理条纹（生长纹）
  ctx.globalAlpha = 0.16;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1;
  const spacing = Math.max(6, m.grainSpacingMm * 14);
  for (let x = -H; x < W + H; x += spacing) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + H * 0.5, H);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  // 参考视角标记
  const ref = interferenceColor(m, refAngle);
  const mx = (refAngle / 70) * W;
  ctx.fillStyle = 'rgba(0,0,0,.55)';
  ctx.fillRect(mx - 1, 0, 2, H);
  ctx.fillStyle = ref.hex;
  ctx.beginPath();
  ctx.arc(mx, H - 12, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,.85)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  // 角标文字
  ctx.font = '10px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,.8)';
  ctx.fillText('0°', 6, H - 8);
  ctx.textAlign = 'right';
  ctx.fillText('70°', W - 6, H - 8);
  ctx.textAlign = 'left';
}

function materialFormModal(ctx: PageCtx, existing?: Material): void {
  const s = ctx.store.data.settings;
  const isNew = !existing;
  const m: Material = existing
    ? { ...existing }
    : {
        id: `mat-user-${Date.now().toString(36)}`,
        name: '',
        category: 'abalone',
        thicknessMm: 0.35,
        layers: 600,
        nFilm: 1.58,
        nSub: 1.62,
        bodyColor: '#2a4a42',
        iridStrength: 0.9,
        grainSpacingMm: 1.0,
        stockAreaMm2: 30000,
        wasteRate: s.wasteRate ?? 0.16,
        note: '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

  const nameI = h('input', { class: 'input', placeholder: '如：鲍鱼贝·孔雀绿', value: m.name });
  const catI = h('select', { class: 'input' },
    (Object.keys(CATEGORY_META) as CategoryId[]).map((c) =>
      h('option', { value: c, selected: m.category === c ? 'selected' : null, text: CATEGORY_META[c].label })));
  const thickI = h('input', { class: 'input', type: 'number', step: '0.001', min: '0.05', value: m.thicknessMm });
  const layersI = h('input', { class: 'input', type: 'number', step: '1', min: '1', value: m.layers });
  const nFilmI = h('input', { class: 'input', type: 'number', step: '0.01', min: '1.3', max: '2.2', value: m.nFilm });
  const nSubI = h('input', { class: 'input', type: 'number', step: '0.01', min: '1.3', max: '2.2', value: m.nSub });
  const bodyI = h('input', { type: 'color', value: m.bodyColor, style: { width: '46px', height: '34px', padding: '2px', background: '#120e0b', border: '1px solid var(--line)', borderRadius: '8px', cursor: 'pointer' } });
  const bodyHexI = h('input', { class: 'input', value: m.bodyColor, maxlength: '7', style: { width: '110px' } });
  bodyI.addEventListener('input', () => { bodyHexI.value = (bodyI as HTMLInputElement).value; });
  bodyHexI.addEventListener('input', () => { if (/^#[0-9a-fA-F]{6}$/.test(bodyHexI.value)) bodyI.value = bodyHexI.value; });
  const iridI = h('input', { type: 'range', min: '0', max: '1', step: '0.01', value: m.iridStrength });
  const iridVal = h('span', { class: 'val', text: m.iridStrength.toFixed(2) });
  iridI.addEventListener('input', () => { iridVal.textContent = Number(iridI.value).toFixed(2); });
  const grainI = h('input', { class: 'input', type: 'number', step: '0.05', min: '0.2', value: m.grainSpacingMm });
  const stockI = h('input', { class: 'input', type: 'number', step: '100', min: '0', value: m.stockAreaMm2 });
  const wasteI = h('input', { class: 'input', type: 'number', step: '0.01', min: '0', max: '0.8', value: m.wasteRate });
  const noteI = h('textarea', { class: 'input', placeholder: '来源、批次、备注…', text: m.note ?? '' });

  const dLamPreview = h('span', { class: 'val', text: '' });
  const updateDLam = () => {
    const t = Number(thickI.value) || 0;
    const l = Number(layersI.value) || 1;
    dLamPreview.textContent = `${Math.round((t * 1e6) / l)} nm/层`;
  };
  thickI.addEventListener('input', updateDLam);
  layersI.addEventListener('input', updateDLam);
  updateDLam();

  const body = h('div', null,
    h('div', { class: 'field' }, h('label', { text: '料号名称' }), nameI),
    h('div', { class: 'form-grid-2' },
      h('div', { class: 'field' }, h('label', { text: '贝料类别' }), catI),
      h('div', { class: 'field' }, h('label', { text: '本体色（贝质底色）' }), h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, bodyI, bodyHexI)),
    ),
    h('div', { class: 'form-grid-2' },
      h('div', { class: 'field' }, h('label', { text: '贝片厚度 mm（记录）' }), thickI),
      h('div', { class: 'field' }, h('label', { text: '珍珠层层数（记录）' }), layersI),
    ),
    h('div', { class: 'field' }, h('label', null, h('span', { text: '等效薄膜周期 = 厚度×10⁶/层数' }), dLamPreview)),
    h('div', { class: 'form-grid-2' },
      h('div', { class: 'field' }, h('label', { text: '膜折射率 n（文石层）' }), nFilmI),
      h('div', { class: 'field' }, h('label', { text: '基底折射率 n' }), nSubI),
    ),
    h('div', { class: 'field' }, h('label', null, h('span', { text: '虹彩强度' }), iridVal), iridI),
    h('div', { class: 'form-grid-2' },
      h('div', { class: 'field' }, h('label', { text: '纹理间距 mm' }), grainI),
      h('div', { class: 'field' }, h('label', { text: '切割损耗率' }), wasteI),
    ),
    h('div', { class: 'field' }, h('label', { text: '库存可用面积 mm²' }), stockI),
    h('div', { class: 'field' }, h('label', { text: '备注' }), noteI),
  );

  const mdl = modal({
    title: isNew ? '新增贝料' : `编辑 · ${existing!.name}`,
    width: 620,
    body,
    footer: [
      h('button', { class: 'btn btn-ghost', onclick: () => mdl.close() }, '取消'),
      h('button', {
        class: 'btn btn-primary',
        onclick: async () => {
          if (!nameI.value.trim()) { toastFn('请填写料号名称', 'warn'); return; }
          const data: Material = {
            ...m,
            name: nameI.value.trim(),
            category: catI.value as CategoryId,
            thicknessMm: Number(thickI.value),
            layers: Math.max(1, Math.round(Number(layersI.value))),
            nFilm: Number(nFilmI.value),
            nSub: Number(nSubI.value),
            bodyColor: bodyHexI.value,
            iridStrength: Number(iridI.value),
            grainSpacingMm: Number(grainI.value),
            stockAreaMm2: Math.max(0, Number(stockI.value)),
            wasteRate: Number(wasteI.value),
            note: noteI.value,
          };
          await ctx.store.saveMaterial(data);
          mdl.close();
          toastFn(isNew ? `已新增贝料「${data.name}」` : `已保存「${data.name}」`, 'success');
        },
      }, '保存'),
    ],
  });
}

function stockModal(ctx: PageCtx, m: Material): void {
  const deltaI = h('input', { class: 'input', type: 'number', step: '100', value: '10000', placeholder: '正数入库 / 负数出库' });
  const noteI = h('input', { class: 'input', placeholder: '事由，如：新到鲍鱼贝原料 3 片' });
  const mdl = modal({
    title: `库存调整 · ${m.name}`,
    width: 460,
    body: h('div', null,
      h('p', { class: 'confirm-msg', style: { marginBottom: '14px' } },
        `当前库存：<b style="color:var(--jade)">${fmtAreaMm2(m.stockAreaMm2)}</b>（损耗率 ${(m.wasteRate * 100).toFixed(0)}%）`),
      h('div', { class: 'field' }, h('label', { text: '面积变动 mm²（正=入库，负=出库）' }), deltaI),
      h('div', { class: 'field' }, h('label', { text: '备注' }), noteI),
    ),
    footer: [
      h('button', { class: 'btn btn-ghost', onclick: () => mdl.close() }, '取消'),
      h('button', {
        class: 'btn btn-gold',
        onclick: async () => {
          const d = Number(deltaI.value);
          if (!Number.isFinite(d) || d === 0) { toastFn('请输入非零面积', 'warn'); return; }
          if (d < 0 && m.stockAreaMm2 + d < 0) { toastFn('出库量超过库存', 'error'); return; }
          await ctx.store.adjustStock(m.id, d, noteI.value || (d > 0 ? '手工入库' : '手工出库'));
          mdl.close();
          toastFn(`库存已调整 ${d > 0 ? '+' : ''}${Math.round(d).toLocaleString()} mm²`, 'success');
        },
      }, '确认'),
    ],
  });
}

export function mountMaterials(root: HTMLElement, ctx: PageCtx): () => void {
  let filter: CatFilter = 'all';
  let query = '';

  const render = (): void => {
    const { materials, logs, settings } = ctx.store.data;
    const refAngle = settings.refAngleDeg ?? 22;
    const filtered = materials.filter((m) => (filter === 'all' || m.category === filter) &&
      (!query || m.name.toLowerCase().includes(query.toLowerCase())));
    const totalStock = materials.reduce((s, m) => s + m.stockAreaMm2, 0);

    const statCards = [
      { k: '贝料料号', v: String(materials.length), cls: 'gold', sub: `三类 · ${(Object.keys(CATEGORY_META) as CategoryId[]).map((c) => `${CATEGORY_META[c].label} ${materials.filter((m) => m.category === c).length}`).join(' / ')}` },
      { k: '库存总面积', v: fmtAreaMm2(totalStock), cls: 'jade', sub: '按可用贝片面积计' },
      { k: '库存流水', v: String(logs.length), cls: '', sub: '扣减 / 退料 / 调整记录' },
      { k: '参考视角', v: `${refAngle}°`, cls: '', sub: '排片配色与卡片标定角' },
    ].map((s) => h('div', { class: 'stat' },
      h('div', { class: 'k', text: s.k }),
      h('div', { class: `v ${s.cls}`, text: s.v }),
      h('div', { class: 'sub', text: s.sub })));

    const catTabs = h('div', { class: 'cat-tabs' },
      (['all', 'abalone', 'luminous', 'pearl'] as CatFilter[]).map((c) =>
        h('button', {
          class: `cat-tab ${filter === c ? 'active' : ''}`,
          onclick: () => { filter = c; render(); },
        },
          c === 'all' ? '全部' : CATEGORY_META[c].label,
          h('span', { class: 'count', text: String(c === 'all' ? materials.length : materials.filter((m) => m.category === c).length) }))),
    );

    const searchI = h('input', {
      class: 'input', placeholder: '搜索料号名称…', value: query,
      style: { maxWidth: '260px' },
      oninput: (e: Event) => { query = (e.target as HTMLInputElement).value; renderGridOnly(); },
    });

    const grid = h('div', { class: 'material-grid' });
    const renderGrid = (): void => {
      grid.innerHTML = '';
      if (filtered.length === 0) {
        grid.append(h('div', { class: 'card card-pad empty-hint', style: { gridColumn: '1/-1' }, text: '没有匹配的贝料，可点击右上角「新增贝料」建立。' }));
        return;
      }
      for (const m of filtered) {
        const dLam = Math.round((m.thicknessMm * 1e6) / m.layers);
        const canvas = h('canvas', { width: '340', height: '96' }) as HTMLCanvasElement;
        const card = h('div', { class: 'card material-card' },
          h('div', { class: 'material-swatch' }, canvas,
            h('span', { class: `badge badge-${m.category} swatch-tag`, text: CATEGORY_META[m.category].label }),
          ),
          h('div', { class: 'material-body' },
            h('div', { class: 'material-name' },
              h('span', { text: m.name }),
              m.builtin ? h('span', { class: 'badge badge-dim', text: '内置' }) : null,
            ),
            h('div', { class: 'material-meta' },
              h('span', { text: '厚度 ' }, h('b', { text: `${m.thicknessMm.toFixed(3)} mm` })),
              h('span', { text: '层数 ' }, h('b', { text: `${m.layers}` })),
              h('span', { text: '片层周期 ' }, h('b', { text: `${dLam} nm` })),
              h('span', { text: '折射率 ' }, h('b', { text: `${m.nFilm}/${m.nSub}` })),
            ),
            h('div', { class: 'material-stock', text: `库存 ${fmtAreaMm2(m.stockAreaMm2)} · 损耗 ${(m.wasteRate * 100).toFixed(0)}%` }),
            h('div', { class: 'material-actions' },
              h('button', { class: 'btn btn-sm btn-gold', title: '入库/出库', onclick: () => stockModal(ctx, m), html: `${iconSvg('box', 14)} 库存` }),
              h('button', { class: 'btn btn-sm', onclick: () => materialFormModal(ctx, m), html: `${iconSvg('settings', 14)} 编辑` }),
              h('button', {
                class: 'btn btn-sm btn-danger', title: '删除',
                onclick: async () => {
                  const ok = await confirmDialog('删除贝料', `确定删除「${m.name}」？已有排片引用它时，预览/清单会显示为未分配，可重新换片。`, '删除', true);
                  if (ok) { await ctx.store.deleteMaterial(m.id); toastFn('已删除', 'success'); }
                },
                html: iconSvg('trash', 14),
              }),
            ),
          ),
        );
        grid.append(card);
        requestAnimationFrame(() => drawSwatch(canvas, m, refAngle));
      }
    };
    const renderGridOnly = (): void => {
      // 搜索时仅重建网格（保留输入焦点）
      const f = materials.filter((m) => (filter === 'all' || m.category === filter) &&
        (!query || m.name.toLowerCase().includes(query.toLowerCase())));
      grid.innerHTML = '';
      if (f.length === 0) {
        grid.append(h('div', { class: 'card card-pad empty-hint', style: { gridColumn: '1/-1' }, text: '没有匹配的贝料。' }));
        return;
      }
      for (const m of f) {
        const dLam = Math.round((m.thicknessMm * 1e6) / m.layers);
        const canvas = h('canvas', { width: '340', height: '96' }) as HTMLCanvasElement;
        const card = h('div', { class: 'card material-card' },
          h('div', { class: 'material-swatch' }, canvas, h('span', { class: `badge badge-${m.category} swatch-tag`, text: CATEGORY_META[m.category].label })),
          h('div', { class: 'material-body' },
            h('div', { class: 'material-name' }, h('span', { text: m.name }), m.builtin ? h('span', { class: 'badge badge-dim', text: '内置' }) : null),
            h('div', { class: 'material-meta' },
              h('span', { text: '厚度 ' }, h('b', { text: `${m.thicknessMm.toFixed(3)} mm` })),
              h('span', { text: '层数 ' }, h('b', { text: `${m.layers}` })),
              h('span', { text: '片层 ' }, h('b', { text: `${dLam} nm` })),
              h('span', { text: 'n ' }, h('b', { text: `${m.nFilm}` })),
            ),
            h('div', { class: 'material-stock', text: `库存 ${fmtAreaMm2(m.stockAreaMm2)}` }),
            h('div', { class: 'material-actions' },
              h('button', { class: 'btn btn-sm btn-gold', onclick: () => stockModal(ctx, m), html: `${iconSvg('box', 14)} 库存` }),
              h('button', { class: 'btn btn-sm', onclick: () => materialFormModal(ctx, m), html: `${iconSvg('settings', 14)} 编辑` }),
              h('button', {
                class: 'btn btn-sm btn-danger',
                onclick: async () => {
                  const ok = await confirmDialog('删除贝料', `确定删除「${m.name}」？`, '删除', true);
                  if (ok) { await ctx.store.deleteMaterial(m.id); toastFn('已删除', 'success'); }
                },
                html: iconSvg('trash', 14),
              }),
            ),
          ),
        );
        grid.append(card);
        requestAnimationFrame(() => drawSwatch(canvas, m, refAngle));
      }
    };
    renderGrid();

    // 流水表
    const logRows = logs.slice(0, 30).map((l) => {
      const m = materials.find((x) => x.id === l.materialId);
      return h('div', { class: 'log-row' },
        h('span', { text: `${fmtTime(l.at)} · ${m?.name ?? l.materialId} · ${l.note}` }),
        h('span', { class: l.deltaAreaMm2 < 0 ? 'neg' : 'pos', text: `${l.deltaAreaMm2 < 0 ? '−' : '+'}${Math.abs(Math.round(l.deltaAreaMm2)).toLocaleString()} mm²` }));
    });

    root.innerHTML = '';
    root.append(
      h('div', { class: 'page' },
        h('div', { class: 'page-head' },
          h('div', null,
            h('h1', { class: 'page-title', html: `${iconSvg('materials', 22)} 贝料库` }),
            h('p', { class: 'page-desc', text: '按鲍鱼贝、夜光贝、珍珠母建立料号，登记贝片厚度与珍珠层层数；等效薄膜周期驱动真实薄膜干涉着色。卡片色条为该料号 0°→70° 视角的干涉色轨迹。' }),
          ),
          h('div', { class: 'page-actions' },
            searchI,
            h('button', { class: 'btn btn-primary', onclick: () => materialFormModal(ctx), html: `${iconSvg('plus', 16)} 新增贝料` }),
          ),
        ),
        h('div', { class: 'stat-row' }, ...statCards),
        catTabs,
        grid,
        h('div', { class: 'card card-pad', style: { marginTop: '22px' } },
          h('div', { class: 'card-title', html: `${iconSvg('cutlist', 16)} 库存流水 <span class="hint">最近 30 条</span>` }),
          logs.length === 0 ? h('div', { class: 'empty-hint', text: '暂无流水。在切片清单确认投料后会自动扣减库存并记录。' })
            : h('div', { class: 'stock-log' }, ...logRows),
        ),
      ),
    );
  };

  render();
  const unsub = ctx.store.subscribe(render);
  return () => unsub();
}
