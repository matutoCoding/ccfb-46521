// 调色板探针：调优种子贝料的 dLam 阶梯与色相过渡
import { interferenceColor, deltaE76, hexToLab, phaseOrderCheck, angleSweep } from '../src/core/optics';
import type { Material } from '../src/types';

function make(spec: Partial<Material> & { id: string; name: string; d: number; layers: number; body: string }): Material {
  const thicknessMm = Math.round((spec.d * spec.layers) / 1e6 * 1000) / 1000;
  return {
    category: 'abalone',
    thicknessMm,
    nFilm: 1.58,
    nSub: 1.62,
    iridStrength: 0.92,
    grainSpacingMm: 1.1,
    stockAreaMm2: 60000,
    wasteRate: 0.16,
    createdAt: 1,
    updatedAt: 1,
    ...spec,
    bodyColor: (spec as unknown as { body?: string }).body ?? spec.bodyColor ?? '#888888',
    thicknessMm,
  } as Material;
}

const specs: Array<{ id: string; name: string; d: number; layers: number; nFilm?: number; nSub?: number; body: string; irid?: number; grain?: number; cat?: Material['category'] }> = [
  { id: 'ab1', name: '鲍鱼贝·孔雀绿', d: 330, layers: 700, nFilm: 1.60, body: '#14382f', irid: 0.95, grain: 1.0, cat: 'abalone' },
  { id: 'yg1', name: '夜光贝·幽夜青', d: 360, layers: 640, nFilm: 1.55, body: '#0e2c24', irid: 0.9, grain: 0.65, cat: 'luminous' },
  { id: 'ab2', name: '鲍鱼贝·碧霄蓝', d: 400, layers: 620, nFilm: 1.58, body: '#15304a', irid: 0.95, grain: 1.05, cat: 'abalone' },
  { id: 'yg2', name: '夜光贝·松烟绿', d: 385, layers: 760, nFilm: 1.57, body: '#1b3a23', irid: 0.92, grain: 0.72, cat: 'luminous' },
  { id: 'zz3', name: '珍珠母·银青', d: 420, layers: 520, nFilm: 1.51, body: '#d7dde2', irid: 0.55, grain: 1.6, cat: 'pearl' },
  { id: 'ab3', name: '鲍鱼贝·霓紫', d: 455, layers: 580, nFilm: 1.62, body: '#38224e', irid: 0.9, grain: 1.2, cat: 'abalone' },
  { id: 'yg4', name: '夜光贝·墨蓝', d: 470, layers: 820, nFilm: 1.6, body: '#0f1e37', irid: 0.9, grain: 0.78, cat: 'luminous' },
  { id: 'yg3', name: '夜光贝·金蟾金', d: 505, layers: 600, nFilm: 1.54, body: '#483814', irid: 0.85, grain: 0.82, cat: 'luminous' },
  { id: 'zz1', name: '珍珠母·月白', d: 540, layers: 480, nFilm: 1.52, body: '#e9e3d5', irid: 0.55, grain: 1.7, cat: 'pearl' },
  { id: 'ab4', name: '鲍鱼贝·流霞粉', d: 575, layers: 560, nFilm: 1.56, body: '#58293c', irid: 0.9, grain: 1.3, cat: 'abalone' },
  { id: 'zz2', name: '珍珠母·粉霞', d: 605, layers: 460, nFilm: 1.53, body: '#e7c8c3', irid: 0.6, grain: 1.8, cat: 'pearl' },
  { id: 'zz4', name: '珍珠母·蜜金', d: 645, layers: 500, nFilm: 1.52, body: '#e2d2a6', irid: 0.55, grain: 1.9, cat: 'pearl' },
];

const mats = specs.map((s) =>
  make({
    id: s.id, name: s.name, d: s.d, layers: s.layers,
    nFilm: s.nFilm ?? 1.58, nSub: 1.62, body: s.body,
    iridStrength: s.irid ?? 0.9, grainSpacingMm: s.grain ?? 1.1,
    category: s.cat ?? 'abalone',
  }),
);

const THETA = 22;
console.log('=== 参考角', THETA, '° 调色板 ===');
const sigs = mats.map((m) => {
  const r = interferenceColor(m, THETA);
  return { m, r };
});
for (const { m, r } of sigs) {
  console.log(
    `${m.id.padEnd(4)} d=${String(Math.round(r.dLamNm)).padStart(3)}nm t=${m.thicknessMm.toFixed(3)}mm L=${String(m.layers).padStart(4)} ` +
    `hex=${r.hex} hue=${String(Math.round(r.hueDeg)).padStart(3)} peak=${String(r.peakLambdaNm).padStart(3)} ` +
    `Lab=(${r.lab.map((v) => v.toFixed(1)).join(',')})`,
  );
}

// 贪心最近邻 Lab 链（平滑色相梯）
const remaining = new Set(sigs);
// 起点：色相最接近 150（绿）
let start = [...remaining].sort((a, b) => Math.abs(a.r.hueDeg - 150) - Math.abs(b.r.hueDeg - 150))[0];
const chain = [start];
remaining.delete(start);
while (remaining.size) {
  const last = chain[chain.length - 1];
  let best: typeof start | null = null;
  let bestD = Infinity;
  for (const s of remaining) {
    const d = deltaE76(last.r.lab, s.r.lab);
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  chain.push(best!);
  remaining.delete(best!);
}
console.log('\n=== Lab 最近邻平滑链（相邻 ΔE76）===');
for (let i = 0; i < chain.length; i++) {
  const cur = chain[i];
  const prev = chain[i - 1];
  const step = prev ? deltaE76(prev.r.lab, cur.r.lab) : 0;
  console.log(
    `[${String(i).padStart(2)}] ${cur.m.id.padEnd(4)} ${cur.m.name.padEnd(14)} hex=${cur.r.hex} hue=${String(Math.round(cur.r.hueDeg)).padStart(3)} stepDE=${step.toFixed(1)}`,
  );
}
const maxStep = Math.max(...chain.slice(1).map((c, i) => deltaE76(chain[i].r.lab, c.r.lab)));
console.log('最大相邻链步 ΔE =', maxStep.toFixed(2), ' 平均 =', (chain.slice(1).reduce((s, c, i) => s + deltaE76(chain[i].r.lab, c.r.lab), 0) / (chain.length - 1)).toFixed(2));

console.log('\n=== 角度扫描（ab1 孔雀绿）===');
for (const row of angleSweep(mats[0], 70, 10)) {
  console.log(`θ=${String(row.theta).padStart(3)}° hue=${String(Math.round(row.hue)).padStart(3)} peak=${row.peakNm}nm ΔE0=${row.de?.toFixed(1)} hex=${row.hex}`);
}
console.log('\n=== 相位条件校验 ===');
for (const m of [mats[0], mats[2], mats[9]]) {
  for (const th of [0, 22, 45, 65]) {
    const chk = phaseOrderCheck(m, th);
    console.log(`${m.id} θ=${th}°`, chk ? `m=${chk.order} 预测峰=${chk.predictedNm.toFixed(1)} 实测峰=${chk.actualNm} 误差=${chk.errorPct.toFixed(1)}%` : 'null');
  }
}
// 目标色 round-trip 误差
const t = hexToLab(sigs[0].r.hex);
console.log('\nhex roundtrip Lab DE =', deltaE76(t, sigs[0].r.lab).toFixed(3));
