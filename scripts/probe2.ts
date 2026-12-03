// 探针2：测量三类 profile 单调 d 扫描的 Lab 弧长与等弧长重采样步长
import { interferenceColor } from '../src/core/optics';
import type { Material } from '../src/types';

const PROFILES = [
  { cat: 'abalone', nFilm: 1.6, nSub: 1.65, body: '#10352d', irid: 0.97, grain: 1.05 },
  { cat: 'luminous', nFilm: 1.56, nSub: 1.61, body: '#0d2a21', irid: 0.93, grain: 0.72 },
  { cat: 'pearl', nFilm: 1.52, nSub: 1.57, body: '#e9e2d2', irid: 0.52, grain: 1.75 },
];
const de = (a: number[], b: number[]) => Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]);

for (const p of PROFILES) {
  const pts: Array<{ d: number; lab: [number,number,number]; hex: string }> = [];
  for (let d = 280; d <= 720; d += 2) {
    const m: Material = {
      id: 'c', name: 'c', category: p.cat as Material['category'],
      thicknessMm: (d*600)/1e6, layers: 600, nFilm: p.nFilm, nSub: p.nSub,
      bodyColor: p.body, iridStrength: p.irid, grainSpacingMm: p.grain,
      stockAreaMm2: 0, wasteRate: 0.15, createdAt: 1, updatedAt: 1,
    };
    const r = interferenceColor(m, 22);
    pts.push({ d, lab: r.lab, hex: r.hex });
  }
  const arc = [0];
  for (let i=1;i<pts.length;i++) arc.push(arc[i-1]+de(pts[i].lab, pts[i-1].lab));
  const total = arc[arc.length-1];
  console.log(`\n=== ${p.cat}  d 280..720 step2: ${pts.length} pts, total Lab arc=${total.toFixed(0)}`);
  // 等弧长重采样 K=24 / 32 / 48 的最大步长（用最近原始点）
  for (const K of [24, 32, 48, 64]) {
    const picked: typeof pts = [];
    const seen = new Set<number>();
    let cur = 0;
    for (let k=0;k<K;k++){
      const target = total*k/(K-1);
      while (cur<arc.length-2 && arc[cur+1]<target) cur++;
      const i = Math.abs(arc[cur]-target) <= Math.abs(arc[cur+1]-target) ? cur : cur+1;
      if (!seen.has(i)) { seen.add(i); picked.push(pts[i]); }
    }
    let mx=0, avg=0;
    for (let i=1;i<picked.length;i++){ const d=de(picked[i].lab,picked[i-1].lab); mx=Math.max(mx,d); avg+=d; }
    avg/=(picked.length-1);
    console.log(`  K=${K} 实际${picked.length}节点 相邻DE avg=${avg.toFixed(1)} max=${mx.toFixed(1)}  d范围 ${picked[0].d}..${picked[picked.length-1].d}`);
  }
  // 打印 K=32 链的 hex/hue
  const K=32; const picked: typeof pts=[]; const seen=new Set<number>(); let cur=0;
  for (let k=0;k<K;k++){ const target=total*k/(K-1); while(cur<arc.length-2&&arc[cur+1]<target)cur++;
    const i=Math.abs(arc[cur]-target)<=Math.abs(arc[cur+1]-target)?cur:cur+1; if(!seen.has(i)){seen.add(i);picked.push(pts[i]);} }
  console.log('  K32 链:', picked.map((p,i)=>`${i}:${p.hex}@${p.d}`).join(' '));
}
