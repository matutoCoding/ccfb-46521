// WebGPU WGSL 着色器源码。
// 薄膜干涉部分与 src/core/optics.ts 逐式对应：
//   文石/有机质交替多层膜 → 特征矩阵传递 → s/p 偏振平均反射率；
//   光谱采样后用同一份 CIE 1931 CMF + D65 表积分到 XYZ→sRGB。
import { CMF_X, CMF_Y, CMF_Z, D65_SPD } from '../core/cmfData';
import type { Quality } from '../types';

export const GPU_SAMPLES: Record<Quality, number> = { high: 26, balanced: 18, low: 12 };
export const GPU_RES_SCALE: Record<Quality, number> = { high: 1, balanced: 0.85, low: 0.7 };
export const GPU_DPR_CAP: Record<Quality, number> = { high: 1.75, balanced: 1.3, low: 1 };

function wgslF32Array(name: string, arr: readonly number[]): string {
  return `const ${name}: array<f32, ${arr.length}> = array<f32, ${arr.length}>(\n  ${arr.map((v) => v.toFixed(6)).join(', ')}\n);`;
}

const CMF_DECLS = [
  wgslF32Array('CMF_X', CMF_X),
  wgslF32Array('CMF_Y', CMF_Y),
  wgslF32Array('CMF_Z', CMF_Z),
  wgslF32Array('D65_SPD', D65_SPD),
].join('\n\n');

const COMMON = /* wgsl */ `
const PI: f32 = 3.141592653589793;
const CMF_N: u32 = 81u;

${CMF_DECLS}

// 在 380..780nm / 5nm 的 81 点表上线性插值
fn table_at(a: array<f32, 81>, wl: f32) -> f32 {
  let t = clamp((wl - 380.0) / 5.0, 0.0, 80.0);
  let i = u32(floor(t));
  let f = fract(t);
  let i2 = min(i + 1u, 80u);
  return mix(a[i], a[i2], f);
}

fn srgb_encode(c: vec3<f32>) -> vec3<f32> {
  let lo = c * 12.92;
  let hi = 1.055 * pow(max(c, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.4)) - 0.055;
  return select(lo, hi, c > vec3<f32>(0.0031308));
}

fn aces(c: vec3<f32>) -> vec3<f32> {
  let x = max(c, vec3<f32>(0.0));
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
}

// ---------- 多层膜传递矩阵（复数用 vec2(re,im)） ----------
fn c_mul(a: vec2<f32>, b: vec2<f32>) -> vec2<f32> {
  return vec2<f32>(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}
fn c_div(a: vec2<f32>, b: vec2<f32>) -> vec2<f32> {
  let d = b.x * b.x + b.y * b.y + 1e-18;
  return vec2<f32>((a.x * b.x + a.y * b.y) / d, (a.y * b.x - a.x * b.y) / d);
}
fn cm_mul(A: array<vec2<f32>, 4>, B: array<vec2<f32>, 4>) -> array<vec2<f32>, 4> {
  var R: array<vec2<f32>, 4>;
  R[0] = c_mul(A[0], B[0]) + c_mul(A[1], B[2]);
  R[1] = c_mul(A[0], B[1]) + c_mul(A[1], B[3]);
  R[2] = c_mul(A[2], B[0]) + c_mul(A[3], B[2]);
  R[3] = c_mul(A[2], B[1]) + c_mul(A[3], B[3]);
  return R;
}
fn snell_cos(n_from: f32, n_to: f32, cos_from: f32) -> f32 {
  let sin_f = sqrt(max(0.0, 1.0 - cos_from * cos_from));
  let sin_t = min(1.0, n_from * sin_f / n_to);
  return sqrt(max(0.0, 1.0 - sin_t * sin_t));
}
fn eta_of(n: f32, cos_t: f32, pol: u32) -> f32 {
  if (pol == 0u) { return n * cos_t; }
  return n / max(1e-6, cos_t);
}
fn layer_matrix(n: f32, d: f32, cos_t: f32, eta: f32, lambda: f32) -> array<vec2<f32>, 4> {
  let delta = 2.0 * PI * n * d * cos_t / lambda;
  let c = cos(delta);
  let s = sin(delta);
  var M: array<vec2<f32>, 4>;
  M[0] = vec2<f32>(c, 0.0);
  M[1] = vec2<f32>(0.0, s / eta);
  M[2] = vec2<f32>(0.0, eta * s);
  M[3] = vec2<f32>(c, 0.0);
  return M;
}

// 单波长多层膜非偏振反射率
fn stack_reflectance(lambda_nm: f32, p: PieceParam, cos_theta0: f32, pol: u32) -> f32 {
  let n0 = 1.0;
  let cos_i0 = clamp(cos_theta0, 0.02, 1.0);
  let eta0 = eta_of(n0, cos_i0, pol);
  var M: array<vec2<f32>, 4> = array<vec2<f32>, 4>(
    vec2<f32>(1.0, 0.0), vec2<f32>(0.0, 0.0),
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0));
  var cos_prev = cos_i0;
  var n_prev = n0;
  let periods = u32(p.periodCount + 0.5);
  for (var k: u32 = 0u; k < 16u; k = k + 1u) {
    if (k >= periods) { break; }
    let cos_a = snell_cos(n_prev, p.nA, cos_prev);
    let mA = layer_matrix(p.nA, p.dPeriodNm * 0.82, cos_a, eta_of(p.nA, cos_a, pol), lambda_nm);
    M = cm_mul(M, mA);
    n_prev = p.nA; cos_prev = cos_a;
    let cos_o = snell_cos(n_prev, p.nO, cos_prev);
    let mO = layer_matrix(p.nO, p.dPeriodNm * 0.18, cos_o, eta_of(p.nO, cos_o, pol), lambda_nm);
    M = cm_mul(M, mO);
    n_prev = p.nO; cos_prev = cos_o;
  }
  let cos_s = snell_cos(n_prev, p.nS, cos_prev);
  let eta_s = eta_of(p.nS, cos_s, pol);
  let B = M[0] + c_mul(M[1], vec2<f32>(eta_s, 0.0));
  let C = M[2] + c_mul(M[3], vec2<f32>(eta_s, 0.0));
  let b2 = B.x * B.x + B.y * B.y + 1e-18;
  let Y = vec2<f32>((C.x * B.x + C.y * B.y) / b2, (C.y * B.x - C.x * B.y) / b2);
  let r = c_div(vec2<f32>(eta0 - Y.x, -Y.y), vec2<f32>(eta0 + Y.x, Y.y));
  return clamp(r.x * r.x + r.y * r.y, 0.0, 1.0);
}

// 光谱积分 → linear sRGB（D65 + CIE1931）
fn interference_linear(p: PieceParam, cos_theta0: f32, samples: u32, white_y: f32, lmin: f32, lmax: f32) -> vec3<f32> {
  var X = 0.0; var Y = 0.0; var Z = 0.0;
  let denom = max(1.0, f32(samples - 1u));
  let dlam = (lmax - lmin) / denom;
  for (var i: u32 = 0u; i < 40u; i = i + 1u) {
    if (i >= samples) { break; }
    let wl = mix(lmin, lmax, f32(i) / denom);
    let rs = stack_reflectance(wl, p, cos_theta0, 0u);
    let rp = stack_reflectance(wl, p, cos_theta0, 1u);
    let R = 0.5 * (rs + rp);
    let spd = table_at(D65_SPD, wl);
    let xb = table_at(CMF_X, wl);
    let yb = table_at(CMF_Y, wl);
    let zb = table_at(CMF_Z, wl);
    X += R * spd * xb * dlam;
    Y += R * spd * yb * dlam;
    Z += R * spd * zb * dlam;
  }
  let xyz = vec3<f32>(X / white_y, Y / white_y, Z / white_y);
  return max(vec3<f32>(
    3.2404542 * xyz.x - 1.5371385 * xyz.y - 0.4985314 * xyz.z,
    -0.9692660 * xyz.x + 1.8760108 * xyz.y + 0.0415560 * xyz.z,
    0.0556434 * xyz.x - 0.2040259 * xyz.y + 1.0572252 * xyz.z), vec3<f32>(0.0));
}
`;

const UNIFORM_AND_STRUCT = /* wgsl */ `
struct Uniforms {
  viewProj: mat4x4<f32>,
  camPos: vec4<f32>,
  lightDir: vec4<f32>,
  baseColor: vec4<f32>,
  params: vec4<f32>,
  lightTint: vec4<f32>,
  optics: vec4<f32>,
};
@group(0) @binding(0) var<uniform> u: Uniforms;

struct PieceParam {
  dPeriodNm: f32,
  nA: f32,
  nO: f32,
  nS: f32,
  iridK: f32,
  grainSpacing: f32,
  grainAngle: f32,
  periodCount: f32,
  flags: vec4<f32>,
  bodyColor: vec4<f32>,
};
@group(0) @binding(1) var<storage, read> pieces: array<PieceParam>;

struct VertexIn {
  @location(0) pos: vec3<f32>,
  @location(1) canon: vec2<f32>,
  @location(2) normal: vec3<f32>,
  @location(3) face: f32,
  @location(4) pieceIdx: f32,
};
struct VertexOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) canon: vec2<f32>,
  @location(2) normal: vec3<f32>,
  @location(3) face: f32,
  @location(4) pieceIdx: f32,
};

@vertex
fn vs_main(v: VertexIn) -> VertexOut {
  var o: VertexOut;
  o.clip = u.viewProj * vec4<f32>(v.pos, 1.0);
  o.worldPos = v.pos;
  o.canon = v.canon;
  o.normal = v.normal;
  o.face = v.face;
  o.pieceIdx = v.pieceIdx;
  return o;
}
`;

export function pieceShaderSource(quality: Quality): string {
  const samples = GPU_SAMPLES[quality];
  return `${COMMON}
${UNIFORM_AND_STRUCT}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4<f32> {
  let idx = u32(in.pieceIdx + 0.5);
  let p = pieces[idx];
  let N = normalize(in.normal);
  let V = normalize(u.camPos.xyz - in.worldPos);
  let L = normalize(u.lightDir.xyz);
  let H = normalize(V + L);
  let time = u.params.x;
  let selIndex = u.params.y;
  let samples = u32(u.params.z + 0.5);
  let whiteY = u.optics.x;
  let lmin = u.optics.y;
  let lmax = u.optics.z;
  let tint = u.lightTint.rgb;

  // 侧面（贝片切割边）：本体暗色 + 简单漫反射/高光，不做薄膜
  if (in.face > 0.5) {
    let ndl = max(dot(N, L), 0.0);
    var col = p.bodyColor.rgb * (0.28 + 0.55 * ndl);
    let spec = pow(max(dot(N, H), 0.0), 32.0) * 0.25;
    col += vec3<f32>(spec);
    col = aces(col);
    return vec4<f32>(srgb_encode(col), 1.0);
  }

  // 有效干涉角：视线-光源半角相对法线（粗糙贝母的等效入射角）
  let cosTheta = clamp(dot(N, H), 0.05, 1.0);
  var irid = interference_linear(p, cosTheta, samples, whiteY, lmin, lmax);

  // 纹理走向（canonical 坐标随片旋转）：生长纹条纹 + 细噪声
  let ga = p.grainAngle;
  let gdir = vec2<f32>(cos(ga), sin(ga));
  let gc = dot(in.canon, gdir);
  let phase = gc * (2.0 * PI / max(p.grainSpacing, 0.25));
  let nse = fract(sin(dot(floor(in.canon * 6.0), vec2<f32>(12.9898, 78.233))) * 43758.5453);
  let grain = 0.5 + 0.5 * sin(phase + nse * 1.2);
  irid *= mix(0.86, 1.0 + 0.16 * grain, 0.55);

  // 本体色混合（与 CPU optics 一致：iridStrength 越低底色越主导）
  let bodyMix = (1.0 - clamp(p.iridK, 0.0, 1.0)) * 0.5;
  var col = mix(irid, p.bodyColor.rgb, bodyMix);

  // 翻面：反面珍珠光泽显著减弱
  if (p.flags.x > 0.5) {
    col = col * 0.3 + p.bodyColor.rgb * 0.55;
  }

  col *= tint * 1.05;

  // 光照：环境 + 漫反射 + Blinn 高光 + 菲涅尔虹彩边缘
  let ndl = max(dot(N, L), 0.0);
  col *= (0.55 + 0.45 * ndl);
  let spec = pow(max(dot(N, H), 0.0), 70.0) * 0.22;
  col += vec3<f32>(spec) * mix(vec3<f32>(1.0), tint, 0.35);
  let fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  col += irid * fres * 0.15;

  // 选中高亮
  if (in.pieceIdx == selIndex) {
    col += vec3<f32>(1.0, 0.78, 0.35) * (0.16 + 0.1 * sin(time * 4.0));
  }

  col = aces(col * u.params.w);
  return vec4<f32>(srgb_encode(col), 1.0);
}
`;
}

/** 漆底（黑漆/朱漆/透明漆）着色器（不含薄膜/CMF 代码） */
export function baseShaderSource(): string {
  return /* wgsl */ `
fn srgb_encode(c: vec3<f32>) -> vec3<f32> {
  let lo = c * 12.92;
  let hi = 1.055 * pow(max(c, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.4)) - 0.055;
  return select(lo, hi, c > vec3<f32>(0.0031308));
}
fn aces(c: vec3<f32>) -> vec3<f32> {
  let x = max(c, vec3<f32>(0.0));
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
}

struct BaseUniforms {
  viewProj: mat4x4<f32>,
  camPos: vec4<f32>,
  lightDir: vec4<f32>,
  baseColor: vec4<f32>,
  params: vec4<f32>,
  lightTint: vec4<f32>,
  optics: vec4<f32>,
};
@group(0) @binding(0) var<uniform> u: BaseUniforms;

struct BVertexIn {
  @location(0) pos: vec3<f32>,
  @location(1) normal: vec3<f32>,
};
struct BVertexOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) normal: vec3<f32>,
};

@vertex
fn bvs(v: BVertexIn) -> BVertexOut {
  var o: BVertexOut;
  o.clip = u.viewProj * vec4<f32>(v.pos, 1.0);
  o.worldPos = v.pos;
  o.normal = v.normal;
  return o;
}

@fragment
fn bfs(in: BVertexOut) -> @location(0) vec4<f32> {
  let N = normalize(in.normal);
  let V = normalize(u.camPos.xyz - in.worldPos);
  let L = normalize(u.lightDir.xyz);
  let H = normalize(V + L);
  let kind = u.baseColor.w;
  var base = u.baseColor.rgb;

  // 透明漆：琥珀木色 + 程序化木纹
  if (kind > 1.5) {
    let grain = 0.5 + 0.5 * sin(in.worldPos.x * 0.35 + sin(in.worldPos.y * 0.12) * 3.0);
    let rings = 0.5 + 0.5 * sin(length(in.worldPos.xy * vec2<f32>(0.05, 0.11)) * 6.0);
    base = mix(vec3<f32>(0.32, 0.16, 0.05), vec3<f32>(0.72, 0.45, 0.18), 0.55 + 0.25 * grain);
    base *= 0.85 + 0.3 * rings;
  } else {
    // 漆面带细微橘皮/刷痕
    let nse = fract(sin(dot(floor(in.worldPos.xy * 2.0), vec2<f32>(12.9898, 78.233))) * 43758.5453);
    base *= 0.94 + 0.1 * nse;
  }

  let ndl = max(dot(N, L), 0.0);
  var col = base * (0.32 + 0.5 * ndl);
  // 大漆清漆高光：锐利主高光 + 微弱柔和光泽（黑漆底保持深黑）
  let ndh = max(dot(N, H), 0.0);
  let spec1 = pow(ndh, 300.0) * 0.8;
  let spec2 = pow(ndh, 30.0) * 0.04;
  col += vec3<f32>(spec1 + spec2) * mix(vec3<f32>(1.0), u.lightTint.rgb, 0.25);
  let fres = pow(1.0 - max(dot(N, V), 0.0), 5.0);
  col += base * fres * 0.8;
  col = aces(col * 1.05);
  return vec4<f32>(srgb_encode(col), 1.0);
}
`;
}
