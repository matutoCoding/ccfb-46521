// 诊断排片赋值与目标色相梯的吻合度
import { buildSeedData } from '../src/core/seed';
import { runArrangement } from '../src/core/arrange';
import { hexToLab, deltaE76, interferenceColor } from '../src/core/optics';
import { DEFAULT_ARRANGE_CONFIG } from '../src/types';

const seed = buildSeedData();
const peony = seed.patterns[0];
const ladder = seed.ladders.abalone;
console.log('abalone ladder N=', ladder.length, ' winStart=floor(N*0.3)=', Math.floor(ladder.length * 0.3));
const winStart = Math.floor(ladder.length * 0.3);
for (let i = winStart; i < winStart + 12; i++) {
  const e = ladder[i];
  const sig = interferenceColor(e.material!, 22);
  const de = deltaE76(e.lab, sig.lab);
  console.log(`chain[${i}] mat=${e.material!.id} name=${e.material!.name} hex=${e.hex} sigHex=${sig.hex} labDE=${de.toFixed(2)} d=${e.d} layers=${e.material!.layers} t=${e.material!.thicknessMm}`);
}

const res = runArrangement(peony, seed.materials, DEFAULT_ARRANGE_CONFIG);
const a = res.assignments;
console.log('\nmatchDE 分布:');
const des = peony.pieces.map((p) => a[p.id].matchDE).sort((x, y) => x - y);
console.log(' min', des[0].toFixed(2), ' p25', des[Math.floor(des.length * 0.25)].toFixed(2), ' median', des[Math.floor(des.length * 0.5)].toFixed(2), ' p75', des[Math.floor(des.length * 0.75)].toFixed(2), ' max', des[des.length - 1].toFixed(2));

// 按 code 采样
const byCode = new Map(peony.pieces.map((p) => [p.code, p]));
for (const code of ['MD-0001', 'MD-0036', 'MD-0072', 'MD-0100', 'MD-0200', 'MD-0300', 'MD-0400', 'MD-0480', 'MD-0500', 'MD-0528']) {
  const p = byCode.get(code);
  if (!p) continue;
  const asg = a[p.id];
  const m = seed.materials.find((x) => x.id === asg.materialId)!;
  // 目标色最近链节点
  const tLab = hexToLab(p.targetColor);
  let bestI = -1, bestD = Infinity;
  ladder.forEach((e, i) => { const d = deltaE76(tLab, e.lab); if (d < bestD) { bestD = d; bestI = i; } });
  console.log(`${code} ${p.region.padEnd(10)} target=${p.targetColor}(近chain[${bestI}] dE=${bestD.toFixed(1)}) -> ${m.id} ${m.name} hex=${interferenceColor(m, 22).hex} matchDE=${asg.matchDE.toFixed(1)} rot=${asg.rotation.toFixed(2)}`);
}

// 每个链窗口材料被用了多少片
const usage: Record<string, number> = {};
for (const p of peony.pieces) usage[a[p.id].materialId] = (usage[a[p.id].materialId] ?? 0) + 1;
console.log('\n用料分布:');
Object.entries(usage).sort((x, y) => y[1] - x[1]).forEach(([id, n]) => {
  const m = seed.materials.find((x) => x.id === id)!;
  console.log(`  ${id} ${m.name.padEnd(16)} ${n} 片`);
});
