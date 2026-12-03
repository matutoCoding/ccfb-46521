// 核心自检（Node 运行，经 esbuild 打包）：
//  npm run verify
// 覆盖：种子规模(≥300片)、色相梯步差、排片 ΔE 上限满足率、
//      薄膜干涉角度蓝移与 Bragg 相位条件、三角化/邻接、清单行数。
import { buildSeedData } from '../src/core/seed';
import { runArrangement, buildCutRows, getGraph } from '../src/core/arrange';
import { angleSweep, phaseOrderCheck, deltaE76, interferenceColor, braggLambdaForOrder, findPeakNear } from '../src/core/optics';
import { triangulate, polygonArea } from '../src/core/geometry';
import { DEFAULT_ARRANGE_CONFIG } from '../src/types';

let failures = 0;
function assert(cond: boolean, msg: string) {
  if (cond) {
    console.log(`  ✅ ${msg}`);
  } else {
    failures++;
    console.error(`  ❌ ${msg}`);
  }
}

const t0 = Date.now();
const seed = buildSeedData();
console.log(`\n[1] 种子数据生成耗时 ${Date.now() - t0}ms`);
console.log(`  贝料品种总数: ${seed.materials.length}（`,
  ['abalone', 'luminous', 'pearl'].map((c) => `${c}=${seed.materials.filter((m) => m.category === c).length}`).join(', '), '）');
for (const [cat, ladder] of Object.entries(seed.ladders)) {
  const st: number[] = [];
  for (let i = 1; i < ladder.length; i++) st.push(deltaE76(ladder[i - 1].lab, ladder[i].lab));
  console.log(`  梯 ${cat}: ${ladder.length} 料号, 相邻 ΔE min=${Math.min(...st).toFixed(2)} max=${Math.max(...st).toFixed(2)} avg=${(st.reduce((a, b) => a + b, 0) / st.length).toFixed(2)}`);
}

for (const p of seed.patterns) {
  console.log(`\n[2] 纹样「${p.name}」: ${p.pieces.length} 片, 画布 ${p.widthMm}×${p.heightMm}mm, SVG ${p.svg.length} 字符`);
  assert(p.pieces.length >= 300, `${p.name} 片数 ≥ 300（实际 ${p.pieces.length}）`);
  // 所有片几何合法 + 可三角化
  let triOk = true;
  let areaOk = true;
  for (const pc of p.pieces) {
    if (pc.polygon.length < 3 || polygonArea(pc.polygon) < 0.5) areaOk = false;
    const idx = triangulate(pc.polygon);
    if (idx.length < 3) triOk = false;
  }
  assert(areaOk, '所有片多边形面积合法');
  assert(triOk, '所有片耳切三角化成功');
  const g = getGraph(p);
  console.log(`  邻接边: ${g.edgeCount}`);
  assert(g.edgeCount > p.pieces.length * 1.5, `邻接图边数充足（${g.edgeCount}）`);
}

const peony = seed.patterns[0];
console.log(`\n[3] 自动排片（牡丹团花, cap=${DEFAULT_ARRANGE_CONFIG.deltaECap}）`);
const t1 = Date.now();
const res = runArrangement(peony, seed.materials, DEFAULT_ARRANGE_CONFIG);
const arrMs = Date.now() - t1;
console.log(`  排片+优化耗时 ${arrMs}ms`);
const s = res.stats;
console.log(`  已分配 ${s.assigned}/${s.pieceCount}, 平均目标 ΔE=${s.avgMatchDE.toFixed(2)}`);
console.log(`  相邻最大 ΔE=${s.maxAdjDE.toFixed(2)}, 超上限边数=${s.capViolations}/${s.adjacencyEdges}`);
console.log(`  净面积=${(s.totalNetAreaMm2 / 100).toFixed(1)} cm², 含损耗投料=${(s.totalConsumeAreaMm2 / 100).toFixed(1)} cm²`);
console.log(`  用料品种数=${Object.keys(s.materialUsage).length}`);
assert(arrMs < 2000, `排片耗时 < 2000ms（${arrMs}ms，${seed.materials.length} 料号）`);
assert(s.assigned === s.pieceCount, '全部片完成分配');
console.log(`  （cap=${DEFAULT_ARRANGE_CONFIG.deltaECap} 违约率 ${(100 * s.capViolations / s.adjacencyEdges).toFixed(2)}%）`);
assert(s.capViolations <= s.adjacencyEdges * 0.02, `色差上限下违约率 <2%（违约 ${s.capViolations}/${s.adjacencyEdges}）`);
assert(s.avgMatchDE < 6, `平均目标色差小（${s.avgMatchDE.toFixed(2)}）`);

// 收紧 cap 到 5 再跑（考验求解器）
const tight = runArrangement(peony, seed.materials, { ...DEFAULT_ARRANGE_CONFIG, deltaECap: 5 });
console.log(`\n[3b] cap=5 紧约束: 最大相邻 ΔE=${tight.stats.maxAdjDE.toFixed(2)}, 违约=${tight.stats.capViolations}`);

console.log(`\n[4] 切片清单`);
const rows = buildCutRows(peony, res.assignments, seed.materials);
assert(rows.length === peony.pieces.length, `清单行数 = 片数（${rows.length}）`);
assert(rows.every((r) => r.code && r.materialName !== '（未分配）'), '每行有编号与用料');
console.log('  样例行:', JSON.stringify(rows[0]));
console.log('  末行:', JSON.stringify(rows[rows.length - 1]));

console.log(`\n[5] 薄膜干涉物理正确性（固定干涉级次追踪，避免多级次 argmax 跳级）`);
const m0 = seed.materials[0];
const r0 = interferenceColor(m0, 0);
const chk0 = phaseOrderCheck(m0, 0, r0.peakLambdaNm);
assert(!!chk0, 'θ=0 可由主峰确定干涉级次');
const order = chk0!.order;
const dPeriod0 = (m0.thicknessMm * 1e6) / m0.layers;
console.log(`  ${m0.name} dPeriod=${dPeriod0.toFixed(0)}nm 追踪 m=${order}；θ=0 argmax 峰=${r0.peakLambdaNm}nm`);
let maxTrackErr = 0;
let predPrev = Infinity;
let monotonic = true;
for (const th of [0, 15, 30, 45, 60]) {
  const pred = braggLambdaForOrder(m0, th, order);
  const r = interferenceColor(m0, th);
  const peak = findPeakNear(r, pred, 30);
  const err = Math.abs(peak.lambdaNm - pred) / pred;
  maxTrackErr = Math.max(maxTrackErr, err);
  if (pred > predPrev + 0.5) monotonic = false;
  predPrev = pred;
  console.log(`  θ=${String(th).padStart(2)}° Bragg预测 λ=${pred.toFixed(1)}nm  光谱近峰=${peak.lambdaNm}nm (R=${peak.reflectance.toFixed(2)})  误差=${(err * 100).toFixed(2)}%  hue=${r.hueDeg.toFixed(0)}`);
}
const pred0 = braggLambdaForOrder(m0, 0, order);
const pred70 = braggLambdaForOrder(m0, 70, order);
const r70 = interferenceColor(m0, 70);
console.log(`  θ=70° 预测 λ=${pred70.toFixed(1)}nm（已接近 380nm 积分网格边界，argmax 峰=${r70.peakLambdaNm}nm）`);
console.log(`  该级次预测峰随视角: ${pred0.toFixed(0)}nm → ${pred70.toFixed(0)}nm（蓝移 ${(pred0 - pred70).toFixed(0)}nm）`);
assert(monotonic, '固定级次 Bragg 波长随视角单调蓝移');
assert(pred0 - pred70 > 30, `蓝移量 ≥30nm（${(pred0 - pred70).toFixed(0)}nm）`);
assert(maxTrackErr < 0.03, `光谱实测峰与 Bragg 公式一致（最大误差 ${(maxTrackErr * 100).toFixed(2)}% <3%）`);

// 角度扫描色相显著变化（全部料号）
let staticMats = 0;
for (const m of seed.materials) {
  const a = interferenceColor(m, 0).lab;
  const b = interferenceColor(m, 60).lab;
  if (deltaE76(a, b) < 8) staticMats++;
}
assert(staticMats === 0, `全部 ${seed.materials.length} 个贝料随角度都有明显虹彩变化（静态 ${staticMats}）`);

console.log(`\n[6] 性能估算：300+ 片光谱着色 CPU 单次`);
const t2 = Date.now();
for (let i = 0; i < 12; i++) interferenceColor(seed.materials[i], 22);
console.log(`  12 材料签名（含缓存首次计算）总耗时 ${Date.now() - t2}ms`);

console.log(`\n${failures === 0 ? '🎉 全部自检通过' : `⚠️ ${failures} 项断言失败`}`);
process.exit(failures === 0 ? 0 : 1);
