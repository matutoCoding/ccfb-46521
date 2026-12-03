// 一次性数据生成脚本：把 CVRL CIE 1931 2° 配色函数(1nm) 与 CIE D65(5nm)
// 压缩到 380..780nm / 5nm 网格，生成 src/core/cmfData.ts（纯数据）。
// CPU 光学 (optics.ts) 与 WGSL 着色器 (webgpu/shader.ts) 共用本表。
// 用法: node scripts/gen-cmf.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cieText = readFileSync(resolve(root, '.tmp-cie/ciexyz31_1.csv'), 'utf8');
const d65Text = readFileSync(resolve(root, '.tmp-cie/std65.txt'), 'utf8');

const cie = new Map();
for (const line of cieText.split(/\r?\n/)) {
  const m = line.trim().match(/^(\d+),([\d.eE+-]+),([\d.eE+-]+),([\d.eE+-]+)$/);
  if (!m) continue;
  cie.set(Number(m[1]), [Number(m[2]), Number(m[3]), Number(m[4])]);
}
const d65 = new Map();
for (const line of d65Text.split(/\r?\n/)) {
  const m = line.trim().match(/^(\d+)\s+([\d.]+)$/);
  if (!m) continue;
  d65.set(Number(m[1]), Number(m[2]));
}

const LMIN = 380, LMAX = 780, STEP = 5;
const wl = [];
for (let l = LMIN; l <= LMAX; l += STEP) wl.push(l);

const X = [], Y = [], Z = [], D = [];
for (const l of wl) {
  const c = cie.get(l);
  if (!c) throw new Error(`CIE table missing ${l}nm`);
  X.push(c[0]); Y.push(c[1]); Z.push(c[2]);
  const d = d65.get(l);
  if (d === undefined) throw new Error(`D65 table missing ${l}nm`);
  D.push(d);
}

const arr = (name, a, digits = 7) =>
  `export const ${name}: readonly number[] = [${a.map((v) => v.toFixed(digits)).join(', ')}];`;

const out = [
  '// 自动生成 by scripts/gen-cmf.mjs —— 请勿手改',
  '// 数据源: CVRL CIE 1931 2° Standard Observer (ciexyz31_1.csv, 1nm)',
  '//         CIE Standard Illuminant D65 (std65.txt, 5nm)',
  `// 网格: ${LMIN}..${LMAX}nm, 步长 ${STEP}nm, 共 ${wl.length} 个采样点`,
  '',
  `export const WAVELENGTHS_NM: readonly number[] = [${wl.join(', ')}];`,
  arr('CMF_X', X),
  arr('CMF_Y', Y),
  arr('CMF_Z', Z),
  arr('D65_SPD', D),
  `export const LAMBDA_COUNT = ${wl.length};`,
  `export const LAMBDA_STEP_NM = ${STEP};`,
  '',
].join('\n');

mkdirSync(resolve(root, 'src/core'), { recursive: true });
writeFileSync(resolve(root, 'src/core/cmfData.ts'), out, 'utf8');
console.log(`Generated cmfData.ts: ${wl.length} wavelengths (${LMIN}-${LMAX} @${STEP}nm)`);
let ysum = 0;
for (let i = 0; i < wl.length; i++) ysum += D[i] * Y[i] * STEP;
console.log('D65*y trapezoid-ish sum (raw):', ysum.toFixed(1));
