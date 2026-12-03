// 页面 5：切片清单 —— 每片编号/尺寸/用料/纹理/翻面，损耗统计与库存扣减，CSV/切割SVG/打印
import { h, toast, confirmDialog, downloadText } from '../lib/dom';
import { iconSvg } from '../lib/icons';
import type { PageCtx } from './ctx';
import type { Pattern, Plan } from '../types';
import { CATEGORY_META } from '../types';
import { buildCutRows } from '../core/arrange';
import { interferenceColor } from '../core/optics';

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function exportCsv(pattern: Pattern, plan: Plan, materials: PageCtx['store']['data']['materials']): void {
  const rows = buildCutRows(pattern, plan.assignments, materials);
  const header = ['切片编号', '纹样部位', '宽mm', '高mm', '面积mm2', '用料料号', '类别', '厚度mm', '层数', '纹理角°', '翻面', '目标色差ΔE'];
  const lines = [header.join(',')];
  for (const r of rows) {
    lines.push([
      r.code, r.region, r.wMm, r.hMm, r.areaMm2, r.materialName,
      CATEGORY_META[r.materialCategory as keyof typeof CATEGORY_META]?.label ?? r.materialCategory,
      r.thicknessMm, r.layers, r.rotationDeg, r.flip ? '是' : '否', r.matchDE,
    ].map(csvCell).join(','));
  }
  downloadText(`${pattern.name}-切片清单.csv`, '﻿' + lines.join('\r\n'), 'text/csv');
  toast(`已导出 ${rows.length} 行 CSV（Excel 可直接打开）`, 'success');
}

function exportCutSvg(pattern: Pattern, plan: Plan, materials: PageCtx['store']['data']['materials']): void {
  const rows = buildCutRows(pattern, plan.assignments, materials);
  const byId = new Map(pattern.pieces.map((p) => [p.id, p]));
  const W = pattern.widthMm, H = pattern.heightMm;
  const paths: string[] = [];
  const labels: string[] = [];
  for (const r of rows) {
    const p = byId.get(r.id);
    if (!p) continue;
    const d = `M ${p.polygon[0].x.toFixed(2)} ${p.polygon[0].y.toFixed(2)} ` +
      p.polygon.slice(1).map((q) => `L ${q.x.toFixed(2)} ${q.y.toFixed(2)}`).join(' ') + ' Z';
    paths.push(`<path d="${d}" fill="none" stroke="#2b2118" stroke-width="0.22"/>`);
    labels.push(`<text x="${p.centroid.x.toFixed(1)}" y="${(p.centroid.y + 1).toFixed(1)}" font-size="2.6" text-anchor="middle" fill="#2b2118" font-family="sans-serif">${r.code.replace(/^(MD|CL|UP)-/, '')}</text>`);
  }
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}">
<rect x="0" y="0" width="${W}" height="${H}" fill="#f7f2e7"/>
<text x="${W / 2}" y="7" font-size="4" text-anchor="middle" fill="#2b2118" font-family="sans-serif">${pattern.name} · 切割图（单位 mm，共 ${rows.length} 片）</text>
${paths.join('\n')}
${labels.join('\n')}
</svg>`;
  downloadText(`${pattern.name}-切割图.svg`, svg, 'image/svg+xml');
  toast('切割 SVG 已导出（按 mm 实际尺寸，可送切割/打印对位）', 'success');
}

export function mountCutlist(root: HTMLElement, ctx: PageCtx, params: string[]): () => void {
  const patterns = ctx.store.data.patterns;
  let pattern: Pattern | undefined = params[0] ? patterns.find((p) => p.id === params[0]) : undefined;
  if (!pattern) pattern = patterns[0];
  if (!pattern) {
    root.append(h('div', { class: 'page' }, h('div', { class: 'card card-pad empty-hint', text: '暂无纹样。' })));
    return () => {};
  }
  const pid = pattern.id;
  let query = '';
  let matFilter = 'all';

  const render = (): void => {
    const store = ctx.store;
    const p = pattern!;
    const plan = store.getPlan(pid);
    const materials = store.data.materials;
    const rows = plan ? buildCutRows(p, plan.assignments, materials) : [];
    const stats = plan?.stats ?? null;

    const patternSelect = h('select', {
      class: 'input', style: { width: 'auto', minWidth: '240px' },
      onchange: (e: Event) => { ctx.navigate(`#/cutlist/${(e.target as HTMLSelectElement).value}`); },
    }, ...patterns.map((x) => h('option', { value: x.id, selected: x.id === pid ? 'selected' : null, text: `${x.name}（${x.pieces.length}片）` })));

    const filteredRows = rows.filter((r) => {
      if (matFilter !== 'all' && r.materialCategory !== matFilter) return false;
      if (!query) return true;
      const q = query.toLowerCase();
      return r.code.toLowerCase().includes(q) || r.region.toLowerCase().includes(q) || r.materialName.toLowerCase().includes(q);
    });

    // 用料/损耗汇总
    const usageEntries = stats ? Object.entries(stats.materialUsage).sort((a, b) => b[1].consumeAreaMm2 - a[1].consumeAreaMm2) : [];
    const totalWaste = stats ? stats.totalConsumeAreaMm2 - stats.totalNetAreaMm2 : 0;
    const wasteRate = stats && stats.totalConsumeAreaMm2 > 0 ? totalWaste / stats.totalConsumeAreaMm2 : 0;

    const summary = h('div', { class: 'cut-summary' },
      sumCard('切片总数', `${rows.length}`, '片', 'gold'),
      sumCard('净贝片面积', ((stats?.totalNetAreaMm2 ?? 0) / 100).toFixed(1), 'cm²', 'jade'),
      sumCard('含损耗投料', ((stats?.totalConsumeAreaMm2 ?? 0) / 100).toFixed(1), 'cm²', ''),
      sumCard('损耗面积 / 率', `${(totalWaste / 100).toFixed(1)} / ${(wasteRate * 100).toFixed(0)}%`, '', 'zhu'),
      sumCard('用料料号', `${usageEntries.length}`, '种', ''),
      sumCard('投料状态', plan?.confirmed ? '已扣减库存' : '未投料', plan?.confirmed ? 'ok' : 'warn'),
    );

    // 用料与库存卡
    const usageCard = h('div', { class: 'card card-pad' },
      h('div', { class: 'card-title', html: `${iconSvg('box', 15)} 用料 · 损耗 · 库存扣减` }),
      usageEntries.length === 0
        ? h('div', { class: 'empty-hint', text: '尚无排片方案，请先在「自动排片」生成。' })
        : h('div', null, ...usageEntries.map(([mid, u]) => {
            const m = materials.find((x) => x.id === mid);
            const after = m ? m.stockAreaMm2 : 0;
            const pct = m ? Math.min(100, (u.consumeAreaMm2 / Math.max(1, m.stockAreaMm2 + u.consumeAreaMm2)) * 100) : 0;
            const sw = m ? interferenceColor(m, plan?.config.refAngleDeg ?? 22).hex : '#888';
            return h('div', { style: { marginBottom: '12px' } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '9px', fontSize: '12.5px' } },
                h('span', { class: 'swatch', style: { background: sw } }),
                h('b', { style: { flex: 1 }, text: m?.name ?? mid }),
                h('span', { class: `badge badge-${m?.category ?? 'dim'}`, text: m ? CATEGORY_META[m.category].label : '' }),
                h('span', { style: { color: 'var(--text-dim)', fontVariantNumeric: 'tabular-nums' }, text: `${u.pieces}片 · 净 ${(u.netAreaMm2 / 100).toFixed(1)}cm² · 投料 ${(u.consumeAreaMm2 / 100).toFixed(1)}cm²` }),
              ),
              h('div', { class: 'material-usage-bar' }, h('i', { style: { width: `${pct}%`, background: `linear-gradient(90deg, ${sw}, var(--gold))` } })),
              h('div', { style: { fontSize: '11px', color: 'var(--text-faint)', marginTop: '3px' }, text: `扣减后库存约 ${(after / 100).toFixed(1)} cm²（${Math.round(after).toLocaleString()} mm²）` }),
            );
          })),
      h('div', { class: 'page-actions', style: { marginTop: '14px' } },
      plan?.confirmed
        ? h('button', {
            class: 'btn btn-danger',
            onclick: async () => {
              const ok = await confirmDialog('撤销投料扣减', '将把本方案已扣的贝料面积全部退回库存，并写入反向流水。确定撤销？', '撤销扣减', true);
              if (ok) { store.reverseDeduction(plan!.id); toast('已撤销扣减，库存已退回', 'success'); }
            },
            html: `${iconSvg('rotate', 15)} 撤销扣减（退料）`,
          })
        : h('button', {
            class: 'btn btn-gold',
            onclick: async () => {
              const ok = await confirmDialog(
                '确认投料并扣减库存',
                `将按清单用料（含切割损耗）从 ${usageEntries.length} 个贝料料号扣减库存并记录流水。此操作可在本页撤销。`,
                '确认扣减',
              );
              if (!ok) return;
              const r = store.confirmDeduction(plan!.id);
              if (r.ok) toast('投料确认完成，库存已扣减并生成流水', 'success', 4200);
              else toast(r.error ?? '扣减失败', 'error', 5000);
            },
            html: `${iconSvg('check', 15)} 确认投料 · 扣减库存`,
          }),
      h('button', { class: 'btn', onclick: () => window.print(), html: `${iconSvg('print', 15)} 打印清单` }),
      ),
    );

    // 筛选/导出工具条
    const searchI = h('input', {
      class: 'input', placeholder: '搜索编号 / 部位 / 料号…', value: query, style: { maxWidth: '260px' },
      oninput: (e: Event) => { query = (e.target as HTMLInputElement).value; renderTableOnly(); },
    });
    const matFilterI = h('select', {
      class: 'input', style: { width: 'auto' },
      onchange: (e: Event) => { matFilter = (e.target as HTMLSelectElement).value; renderTableOnly(); },
    }, h('option', { value: 'all', selected: matFilter === 'all' ? 'selected' : null, text: '全部类别' }),
      ...(['abalone', 'luminous', 'pearl'] as const).map((c) => h('option', { value: c, selected: matFilter === c ? 'selected' : null, text: CATEGORY_META[c].label })));

    const tableHost = h('div', { class: 'table-wrap' });
    const renderTable = (): void => {
      tableHost.innerHTML = '';
      const table = h('table', { class: 'table' });
      table.append(h('thead', null, h('tr', null,
        h('th', { text: '编号' }), h('th', { text: '部位' }),
        h('th', { class: 'num', text: '宽×高 mm' }), h('th', { class: 'num', text: '面积 mm²' }),
        h('th', { text: '用料' }), h('th', { class: 'num', text: '厚/层' }),
        h('th', { class: 'num', text: '纹理角' }), h('th', { text: '面' }), h('th', { class: 'num', text: 'ΔE' }),
        h('th', { text: '' }),
      )));
      const tb = h('tbody');
      for (const r of filteredRows) {
        const m = materials.find((x) => x.name === r.materialName) ?? materials.find((x) => x.id === r.materialCategory);
        const sw = m ? interferenceColor(m, plan?.config.refAngleDeg ?? 22).hex : '#666';
        tb.append(h('tr', null,
          h('td', { class: 'mono', text: r.code }),
          h('td', { text: r.region }),
          h('td', { class: 'num', text: `${r.wMm}×${r.hMm}` }),
          h('td', { class: 'num', text: r.areaMm2.toFixed(1) }),
          h('td', null, h('span', { class: 'swatch', style: { background: sw } }), r.materialName),
          h('td', { class: 'num', text: `${r.thicknessMm.toFixed(3)}/${r.layers}` }),
          h('td', { class: 'num', text: `${r.rotationDeg}°` }),
          h('td', null, r.flip ? h('span', { class: 'badge badge-warn', text: '反面' }) : h('span', { class: 'badge badge-dim', text: '正面' })),
          h('td', { class: 'num', style: { color: r.matchDE > 8 ? 'var(--err)' : r.matchDE > 4 ? 'var(--warn)' : 'var(--ok)' }, text: r.matchDE.toFixed(1) }),
          h('td', null, h('button', { class: 'btn btn-xs btn-ghost', onclick: () => ctx.navigate(`#/arrange/${pid}`), text: '排片' })),
        ));
      }
      table.append(tb);
      tableHost.append(table);
      if (filteredRows.length === 0) tableHost.append(h('div', { class: 'empty-hint', text: '没有符合筛选条件的切片。' }));
    };
    const renderTableOnly = (): void => renderTable();
    renderTable();

    root.innerHTML = '';
    root.append(
      h('div', { class: 'page' },
        h('div', { class: 'page-head' },
          h('div', null,
            h('h1', { class: 'page-title', html: `${iconSvg('cutlist', 22)} 切片清单` }),
            h('p', { class: 'page-desc', text: '每片贝片的编号、尺寸、面积与用料（料号/厚度/层数）、纹理角度与正反面；汇总损耗并可确认投料自动扣减贝料库存。' }),
          ),
          h('div', { class: 'page-actions no-print' }, patternSelect,
            h('button', { class: 'btn', onclick: () => plan && exportCsv(p, plan, materials), html: `${iconSvg('download', 15)} 导出 CSV` }),
            h('button', { class: 'btn', onclick: () => plan && exportCutSvg(p, plan, materials), html: `${iconSvg('patterns', 15)} 切割 SVG` }),
          ),
        ),
        summary,
        usageCard,
        h('div', { class: 'card card-pad', style: { marginTop: '16px', padding: '14px 16px' } },
          h('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '12px' } },
            h('div', { class: 'card-title', style: { margin: '0', flex: 1 }, html: `${iconSvg('cutlist', 15)} 明细（${filteredRows.length}/${rows.length}）` }),
            searchI, matFilterI,
          ),
          tableHost,
        ),
      ),
    );
  };

  render();
  const unsub = ctx.store.subscribe(render);
  return () => unsub();
}

function sumCard(k: string, v: string, unitOrCls: string, cls?: string): HTMLElement {
  const clsName = cls ?? unitOrCls;
  const unit = cls ? unitOrCls : '';
  return h('div', { class: 'stat' },
    h('div', { class: 'k', text: k }),
    h('div', { class: `v ${clsName === 'ok' ? 'jade' : clsName === 'warn' ? 'zhu' : clsName ? clsName : 'gold'}`, text: v }),
    h('div', { class: 'sub', text: unit }));
}
