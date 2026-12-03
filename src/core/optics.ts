// 薄膜/多层膜干涉光学核心（CPU 参考实现）
//
// 物理模型（与 src/webgpu/shader.ts 的 WGSL 逐式对应）：
//   螺钿珍珠层是文石片层(nA≈1.6)与有机质层(nO≈1.38)交替的周期多层膜。
//   每枚贝料记录「厚度 thicknessMm」与「层数 layers」，推导片层周期
//     dP = thicknessMm * 1e6 / layers  (nm)
//   每个周期 = 0.82·dP 文石 + 0.18·dP 有机质；记录层数映射为有效相干周期数
//     N = clamp(round(layers/80), 4, 16)
//   采用特征矩阵（Transfer Matrix）逐膜层计算相干反射：
//     δ_j = 2π·n_j·d_j·cosθ_j / λ          （单层单向相位）
//     M_j = [[cosδ, i·sinδ/η],[i·η·sinδ, cosδ]]，s 偏振 η=n·cosθ，p 偏振 η=n/cosθ
//     M = M_1·M_2·…·M_N；r = (η0 − Y)/(η0 + Y)，Y = C/B，R = |r|²
//   非偏振光取 Rs/Rp 平均。
//   Bragg 条件 2·(nA·dA·cosθA + nO·dO·cosθO) = m·λ 决定主峰；
//   视角增大 → 各 cosθ 减小 → 主峰蓝移（「一转角度虹彩变色」的公式来源）。
//
// 光谱积分：CIE 1931 2° 配色函数 + D65，380..780nm / 5nm 网格
//   → 归一化 XYZ → linear sRGB → Lab(ΔE76) / hex。
// CPU 与 WebGPU 共用 src/core/cmfData.ts 同一份 CMF/D65 数据与同一套公式。

import {
  WAVELENGTHS_NM,
  CMF_X,
  CMF_Y,
  CMF_Z,
  D65_SPD,
  LAMBDA_STEP_NM,
  LAMBDA_COUNT,
} from './cmfData';
import type { Material } from '../types';

export const DEG = Math.PI / 180;

// ---------- 颜色空间基础 ----------

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(c: number): number {
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

export function hexToRgb01(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(full, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function hexToLinearRgb(hex: string): [number, number, number] {
  const [r, g, b] = hexToRgb01(hex);
  return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
}

export function rgb01ToHex(r: number, g: number, b: number): string {
  const to = (v: number) =>
    Math.round(clamp01(v) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`;
}

export function linearRgbToHex(c: [number, number, number]): string {
  return rgb01ToHex(linearToSrgb(c[0]), linearToSrgb(c[1]), linearToSrgb(c[2]));
}

export function linearSrgbToXyz(c: [number, number, number]): [number, number, number] {
  const [r, g, b] = c;
  return [
    0.4124564 * r + 0.3575761 * g + 0.1804375 * b,
    0.2126729 * r + 0.7151522 * g + 0.072175 * b,
    0.0193339 * r + 0.119192 * g + 0.9503041 * b,
  ];
}

export function xyzToLinearSrgb(xyz: [number, number, number]): [number, number, number] {
  const [x, y, z] = xyz;
  return [
    3.2404542 * x - 1.5371385 * y - 0.4985314 * z,
    -0.969266 * x + 1.8760108 * y + 0.041556 * z,
    0.0556434 * x - 0.2040259 * y + 1.0572252 * z,
  ];
}

export function hexToLab(hex: string): [number, number, number] {
  return xyzToLab(linearSrgbToXyz(hexToLinearRgb(hex)));
}

function trapezoidWeights(): number[] {
  const w = new Array<number>(LAMBDA_COUNT).fill(LAMBDA_STEP_NM);
  w[0] = LAMBDA_STEP_NM / 2;
  w[LAMBDA_COUNT - 1] = LAMBDA_STEP_NM / 2;
  return w;
}
const TRAP_W = trapezoidWeights();

function computeWhitePoint(): [number, number, number] {
  let X = 0,
    Y = 0,
    Z = 0;
  for (let i = 0; i < LAMBDA_COUNT; i++) {
    X += D65_SPD[i] * CMF_X[i] * TRAP_W[i];
    Y += D65_SPD[i] * CMF_Y[i] * TRAP_W[i];
    Z += D65_SPD[i] * CMF_Z[i] * TRAP_W[i];
  }
  return [X / Y, 1, Z / Y];
}
export const D65_WHITE = computeWhitePoint();

export function xyzToLab(
  xyz: [number, number, number],
  white: [number, number, number] = D65_WHITE,
): [number, number, number] {
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(xyz[0] / white[0]);
  const fy = f(xyz[1] / white[1]);
  const fz = f(xyz[2] / white[2]);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** ΔE76（排片「相邻片色差上限」使用的度量） */
export function deltaE76(a: [number, number, number], b: [number, number, number]): number {
  const dL = a[0] - b[0];
  const da = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dL * dL + da * da + db * db);
}

export function rgb01ToHueDeg(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d < 1e-6) return 0;
  let h: number;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}

// ---------- 多层膜传递矩阵 ----------

export interface MultiStack {
  /** 入射介质折射率（空气=1） */
  n0: number;
  /** 文石片层折射率 */
  nA: number;
  dA: number; // nm
  /** 有机质层折射率 */
  nO: number;
  dO: number; // nm
  /** 有效周期数 */
  periods: number;
  /** 基底折射率 */
  nS: number;
}

/** 由贝料记录推导多层膜参数 */
export function stackFromMaterial(m: Material): MultiStack & {
  dPeriodNm: number;
  dLamNm: number;
  periodCount: number;
} {
  const dPeriodNm = (m.thicknessMm * 1_000_000) / Math.max(1, m.layers);
  const dA = dPeriodNm * 0.82;
  const dO = dPeriodNm * 0.18;
  const periodCount = Math.max(4, Math.min(16, Math.round(m.layers / 80)));
  return {
    n0: 1.0,
    nA: m.nFilm,
    dA,
    nO: 1.38,
    dO,
    periods: periodCount,
    nS: m.nSub,
    dPeriodNm,
    dLamNm: dPeriodNm,
    periodCount,
  };
}

interface Cx {
  re: number;
  im: number;
}
const cxMul = (a: Cx, b: Cx): Cx => ({
  re: a.re * b.re - a.im * b.im,
  im: a.re * b.im + a.im * b.re,
});
const cxAdd = (a: Cx, b: Cx): Cx => ({ re: a.re + b.re, im: a.im + b.im });

/**
 * 多层膜反射率（指定偏振）。
 * 矩阵约定: [B; C] = M_total · [1; ηS]，输入导纳 Y = C/B，r = (η0-Y)/(η0+Y)。
 */
function multilayerRPolarized(
  lambdaNm: number,
  st: MultiStack,
  theta0Deg: number,
  polarization: 's' | 'p',
): number {
  const cosI0 = Math.cos(theta0Deg * DEG);
  // 逐层 Snell 角
  const sin0 = Math.sqrt(Math.max(0, 1 - cosI0 * cosI0));
  const angleIn = (nFrom: number, nTo: number, cosFrom: number): { cosT: number } => {
    const sinT = Math.min(1, ((nFrom * Math.sqrt(Math.max(0, 1 - cosFrom * cosFrom))) / nTo));
    return { cosT: Math.sqrt(Math.max(0, 1 - sinT * sinT)) };
  };
  const eta = (n: number, cosT: number) => (polarization === 's' ? n * cosT : n / Math.max(1e-6, cosT));

  // 组装总矩阵（复数元素；虚部来自 i·sinδ）
  // M_j = [[cosδ, i sinδ/η],[i η sinδ, cosδ]]
  let M: [[Cx, Cx], [Cx, Cx]] = [
    [{ re: 1, im: 0 }, { re: 0, im: 0 }],
    [{ re: 0, im: 0 }, { re: 1, im: 0 }],
  ];
  const mulMat = (
    A: [[Cx, Cx], [Cx, Cx]],
    B: [[Cx, Cx], [Cx, Cx]],
  ): [[Cx, Cx], [Cx, Cx]] => [
    [cxAdd(cxMul(A[0][0], B[0][0]), cxMul(A[0][1], B[1][0])), cxAdd(cxMul(A[0][0], B[0][1]), cxMul(A[0][1], B[1][1]))],
    [cxAdd(cxMul(A[1][0], B[0][0]), cxMul(A[1][1], B[1][0])), cxAdd(cxMul(A[1][0], B[0][1]), cxMul(A[1][1], B[1][1]))],
  ];
  const layerMatrix = (n: number, d: number, cosT: number): [[Cx, Cx], [Cx, Cx]] => {
    const delta = (2 * Math.PI * n * d * cosT) / lambdaNm;
    const c = Math.cos(delta);
    const s = Math.sin(delta);
    const e = eta(n, cosT);
    return [
      [{ re: c, im: 0 }, { re: 0, im: s / e }],
      [{ re: 0, im: e * s }, { re: c, im: 0 }],
    ];
  };

  // 入射侧角度
  let cosPrev = cosI0;
  let nPrev = st.n0;
  for (let p = 0; p < st.periods; p++) {
    // 文石层
    const aAng = angleIn(nPrev, st.nA, cosPrev);
    const Ma = layerMatrix(st.nA, st.dA, aAng.cosT);
    M = mulMat(M, Ma);
    nPrev = st.nA;
    cosPrev = aAng.cosT;
    // 有机质层
    const oAng = angleIn(nPrev, st.nO, cosPrev);
    const Mo = layerMatrix(st.nO, st.dO, oAng.cosT);
    M = mulMat(M, Mo);
    nPrev = st.nO;
    cosPrev = oAng.cosT;
  }
  // 基底
  const sAng = angleIn(nPrev, st.nS, cosPrev);
  const etaS = eta(st.nS, sAng.cosT);
  const eta0 = eta(st.n0, cosI0);

  // [B; C] = M · [1; etaS]
  const Bv = cxAdd(M[0][0], cxMul(M[0][1], { re: etaS, im: 0 }));
  const Cv = cxAdd(M[1][0], cxMul(M[1][1], { re: etaS, im: 0 }));
  // Y = C / B
  const b2 = Bv.re * Bv.re + Bv.im * Bv.im;
  if (b2 < 1e-18) return 0;
  const Y: Cx = {
    re: (Cv.re * Bv.re + Cv.im * Bv.im) / b2,
    im: (Cv.im * Bv.re - Cv.re * Bv.im) / b2,
  };
  // r = (eta0 - Y)/(eta0 + Y)
  const num: Cx = { re: eta0 - Y.re, im: -Y.im };
  const den: Cx = { re: eta0 + Y.re, im: Y.im };
  const d2 = den.re * den.re + den.im * den.im;
  if (d2 < 1e-18) return 0;
  const r: Cx = {
    re: (num.re * den.re + num.im * den.im) / d2,
    im: (num.im * den.re - num.re * den.im) / d2,
  };
  return clamp01(r.re * r.re + r.im * r.im);
}

/** 多层膜非偏振反射率 0..1 */
export function multilayerReflectance(lambdaNm: number, st: MultiStack, theta0Deg: number): number {
  const rs = multilayerRPolarized(lambdaNm, st, theta0Deg, 's');
  const rp = multilayerRPolarized(lambdaNm, st, theta0Deg, 'p');
  return (rs + rp) / 2;
}

/** 兼容旧调用的单膜入口（自检/对比用）：等效为 1 个周期的 TM */
export function filmReflectance(lambdaNm: number, stack: FilmStackLike, theta0Deg: number): number {
  const st: MultiStack = {
    n0: stack.n0 ?? 1,
    nA: stack.nFilm,
    dA: stack.dNm * 0.82,
    nO: 1.38,
    dO: stack.dNm * 0.18,
    periods: 1,
    nS: stack.nSub,
  };
  return multilayerReflectance(lambdaNm, st, theta0Deg);
}
export interface FilmStackLike {
  dNm: number;
  nFilm: number;
  nSub: number;
  n0?: number;
}

// ---------- 外观计算与缓存 ----------

export type LightTempId = 'd65' | 'warm' | 'cool';

/** 光源色温 linear-sRGB 乘子（与 WGSL lightTint 一致） */
export function lightTintLinear(temp: LightTempId): [number, number, number] {
  switch (temp) {
    case 'warm':
      return [1.1, 0.98, 0.82];
    case 'cool':
      return [0.86, 0.97, 1.12];
    default:
      return [1, 1, 1];
  }
}

export interface InterferenceResult {
  spectrum: number[];
  wavelengths: number[];
  peakLambdaNm: number;
  xyz: [number, number, number];
  iridLinear: [number, number, number];
  linear: [number, number, number];
  hex: string;
  lab: [number, number, number];
  hueDeg: number;
  dPeriodNm: number;
  periodCount: number;
}

const sigCache = new Map<string, InterferenceResult>();

/**
 * 计算某贝料在指定观察角下的虹彩外观（CPU 参考）。
 * @param thetaDeg 观察/入射等效角（相对法线，度）
 * @param flip 翻面（反面珍珠光泽显著减弱）
 * @param temp 光源色温
 */
export function interferenceColor(
  m: Material,
  thetaDeg: number,
  flip = false,
  temp: LightTempId = 'd65',
): InterferenceResult {
  const thetaKey = Math.round(thetaDeg * 10) / 10;
  const key = `${m.id}|${m.updatedAt}|${m.thicknessMm}|${m.layers}|${m.nFilm}|${m.nSub}|${m.bodyColor}|${m.iridStrength}|${m.grainSpacingMm}|${thetaKey}|${flip}|${temp}`;
  const cached = sigCache.get(key);
  if (cached) return cached;

  const st = stackFromMaterial(m);
  const spectrum = new Array<number>(LAMBDA_COUNT);
  let peakIdx = 0;
  for (let i = 0; i < LAMBDA_COUNT; i++) {
    const R = multilayerReflectance(WAVELENGTHS_NM[i], st, thetaKey);
    spectrum[i] = R;
    if (R > spectrum[peakIdx]) peakIdx = i;
  }

  let X = 0,
    Y = 0,
    Z = 0;
  for (let i = 0; i < LAMBDA_COUNT; i++) {
    const w = TRAP_W[i];
    const r = spectrum[i];
    X += r * D65_SPD[i] * CMF_X[i] * w;
    Y += r * D65_SPD[i] * CMF_Y[i] * w;
    Z += r * D65_SPD[i] * CMF_Z[i] * w;
  }
  let yWhite = 0;
  for (let i = 0; i < LAMBDA_COUNT; i++) yWhite += D65_SPD[i] * CMF_Y[i] * TRAP_W[i];
  const xyz: [number, number, number] = [X / yWhite, Y / yWhite, Z / yWhite];
  const iridLinear = xyzToLinearSrgb(xyz);

  const bodyLin = hexToLinearRgb(m.bodyColor);
  const bodyMix = (1 - clamp01(m.iridStrength)) * 0.5;
  let linear: [number, number, number] = [
    iridLinear[0] * (1 - bodyMix) + bodyLin[0] * bodyMix,
    iridLinear[1] * (1 - bodyMix) + bodyLin[1] * bodyMix,
    iridLinear[2] * (1 - bodyMix) + bodyLin[2] * bodyMix,
  ];
  if (flip) {
    linear = [
      linear[0] * 0.3 + bodyLin[0] * 0.55,
      linear[1] * 0.3 + bodyLin[1] * 0.55,
      linear[2] * 0.3 + bodyLin[2] * 0.55,
    ];
  }
  const tint = lightTintLinear(temp);
  linear = [linear[0] * tint[0] * 1.05, linear[1] * tint[1] * 1.05, linear[2] * tint[2] * 1.05];
  linear = [clamp01(linear[0]), clamp01(linear[1]), clamp01(linear[2])];

  const hex = linearRgbToHex(linear);
  const lab = xyzToLab(linearSrgbToXyz(linear));
  const [r0, g0, b0] = [linearToSrgb(linear[0]), linearToSrgb(linear[1]), linearToSrgb(linear[2])];
  const result: InterferenceResult = {
    spectrum,
    wavelengths: [...WAVELENGTHS_NM],
    peakLambdaNm: WAVELENGTHS_NM[peakIdx],
    xyz,
    iridLinear,
    linear,
    hex,
    lab,
    hueDeg: rgb01ToHueDeg(r0, g0, b0),
    dPeriodNm: st.dPeriodNm,
    periodCount: st.periodCount,
  };
  sigCache.set(key, result);
  if (sigCache.size > 600) {
    const firstKey = sigCache.keys().next().value;
    if (firstKey) sigCache.delete(firstKey);
  }
  return result;
}

/** 排片配色签名：D65 正面 Lab */
export function materialSignatureLab(m: Material, refAngleDeg: number): [number, number, number] {
  return interferenceColor(m, refAngleDeg, false, 'd65').lab;
}

/** 角度扫描（物理验证图/自检） */
export function angleSweep(
  m: Material,
  maxDeg = 75,
  step = 2,
): Array<{ theta: number; hue: number; hex: string; peakNm: number; de: number }> {
  const out = [];
  const base = interferenceColor(m, 0, false, 'd65');
  for (let a = 0; a <= maxDeg; a += step) {
    const r = interferenceColor(m, a, false, 'd65');
    out.push({
      theta: a,
      hue: r.hueDeg,
      hex: r.hex,
      peakNm: r.peakLambdaNm,
      de: deltaE76(r.lab, base.lab),
    });
  }
  return out;
}

/**
 * 固定干涉级次 m 下的 Bragg 主峰预测波长：
 *   λ_m(θ) = 2·(nA·dA·cosθA + nO·dO·cosθO) / m
 * 视角增大 → cosθ 减小 → λ_m 蓝移。
 */
export function braggLambdaForOrder(m: Material, theta0Deg: number, order: number): number {
  const st = stackFromMaterial(m);
  const cosI0 = Math.cos(theta0Deg * DEG);
  const sin0 = Math.sqrt(Math.max(0, 1 - cosI0 * cosI0));
  const cosA = Math.sqrt(Math.max(0, 1 - Math.min(1, (1 / st.nA) * sin0) ** 2));
  const sinAO = Math.min(1, (st.nA * Math.sqrt(Math.max(0, 1 - cosA * cosA))) / st.nO);
  const cosO = Math.sqrt(Math.max(0, 1 - sinAO * sinAO));
  return (2 * (st.nA * st.dA * cosA + st.nO * st.dO * cosO)) / order;
}

/** 在光谱中目标波长 ±windowNm 内找反射率最大的采样波长 */
export function findPeakNear(
  r: InterferenceResult,
  targetNm: number,
  windowNm = 28,
): { lambdaNm: number; reflectance: number } {
  let bestIdx = -1;
  let bestR = -1;
  for (let i = 0; i < r.wavelengths.length; i++) {
    if (Math.abs(r.wavelengths[i] - targetNm) <= windowNm && r.spectrum[i] > bestR) {
      bestR = r.spectrum[i];
      bestIdx = i;
    }
  }
  if (bestIdx < 0) return { lambdaNm: targetNm, reflectance: 0 };
  return { lambdaNm: r.wavelengths[bestIdx], reflectance: bestR };
}

/**
 * Bragg 相位条件校验：用主峰反查级次 m，比较
 * 2·(nA·dA·cosθA + nO·dO·cosθO) / m 与实测主峰波长。
 */
export function phaseOrderCheck(
  m: Material,
  theta0Deg: number,
  lambdaNm?: number,
): { order: number; predictedNm: number; actualNm: number; errorPct: number } | null {
  const st = stackFromMaterial(m);
  const r = interferenceColor(m, theta0Deg);
  const lam = lambdaNm ?? r.peakLambdaNm;
  const cosI0 = Math.cos(theta0Deg * DEG);
  const sin0 = Math.sqrt(Math.max(0, 1 - cosI0 * cosI0));
  const cosA = Math.sqrt(Math.max(0, 1 - Math.min(1, (1 / st.nA) * sin0) ** 2));
  const sinAO = Math.min(1, ((st.nA * Math.sqrt(Math.max(0, 1 - cosA * cosA))) / st.nO));
  const cosO = Math.sqrt(Math.max(0, 1 - sinAO * sinAO));
  const opticalPeriod = st.nA * st.dA * cosA + st.nO * st.dO * cosO;
  const roundTrip = 2 * opticalPeriod;
  const order = Math.round(roundTrip / lam);
  if (order < 1) return null;
  const predicted = roundTrip / order;
  return { order, predictedNm: predicted, actualNm: lam, errorPct: (Math.abs(predicted - lam) / lam) * 100 };
}
