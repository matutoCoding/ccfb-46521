// 螺钿排片系统 —— 全局领域模型类型

export type CategoryId = 'abalone' | 'luminous' | 'pearl';

export interface Material {
  id: string;
  /** 贝料名称，如「鲍鱼贝·孔雀绿」 */
  name: string;
  category: CategoryId;
  /** 贝片成品厚度 mm（记录项） */
  thicknessMm: number;
  /** 珍珠层片层数（记录项，用于推导等效薄膜周期） */
  layers: number;
  /** 薄膜（珍珠层）折射率 */
  nFilm: number;
  /** 基底折射率 */
  nSub: number;
  /** 本体色（sRGB hex，贝质底色） */
  bodyColor: string;
  /** 虹彩强度 0..1 */
  iridStrength: number;
  /** 纹理（生长纹/层纹）间距 mm，用于排片纹理匹配与着色器纹理频率 */
  grainSpacingMm: number;
  /** 库存可用面积 mm² */
  stockAreaMm2: number;
  /** 切割损耗率 0..1（锯缝+边角） */
  wasteRate: number;
  note?: string;
  builtin?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface Vec2 {
  x: number;
  y: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 一枚可切割贝片（SVG 拆分后的最小单元，坐标单位 mm） */
export interface Piece {
  id: string;
  /** 切片编号（清单编号，如 LD-0001），排片后按序生成 */
  code: string;
  patternId: string;
  /** 纹样部位 / 区域名 */
  region: string;
  /** 多边形轮廓（mm，纹样坐标系，已居中前的原始坐标） */
  polygon: Vec2[];
  centroid: Vec2;
  bbox: Box;
  areaMm2: number;
  /** 来自 SVG 填充的目标色 hex */
  targetColor: string;
  /** 纹理走向角 rad（多边形主轴） */
  flowAngle: number;
  /** 源 SVG 图元序号 */
  shapeIndex: number;
}

export interface Pattern {
  id: string;
  name: string;
  desc: string;
  /** 原始 SVG 文本（内置纹样为生成的 SVG） */
  svg: string;
  widthMm: number;
  heightMm: number;
  pieces: Piece[];
  builtin?: boolean;
  /** 导入时的坐标映射参数（供重新拆分复现） */
  importOpts?: { targetWidthMm?: number; mmPerUnit?: number; maxPieceMm?: number };
  createdAt: number;
}

export interface Assignment {
  materialId: string;
  /** 渲染/切割纹理旋转角 rad（绕片心） */
  rotation: number;
  /** 翻面（反面朝上，虹彩显著减弱） */
  flip: boolean;
  /** 手动锁定：自动排片不覆盖 */
  locked: boolean;
  /** 排片时与目标色的 ΔE76 */
  matchDE: number;
}

export type PlanAssignments = Record<string, Assignment>;

export interface ArrangeConfig {
  /** 相邻片色差上限 ΔE76 */
  deltaECap: number;
  /** 排片配色参考视角（相对法线，度） */
  refAngleDeg: number;
  /** 目标色匹配权重 */
  colorWeight: number;
  /** 相邻色相过渡权重 */
  smoothWeight: number;
  /** 纹理走向权重 */
  textureWeight: number;
  /** 库存面积约束 */
  inventoryAware: boolean;
}

export interface MaterialUsage {
  pieces: number;
  /** 净贝片面积 Σ piece.area */
  netAreaMm2: number;
  /** 含损耗投料面积 = net * (1 + wasteRate) */
  consumeAreaMm2: number;
}

export interface PlanStats {
  pieceCount: number;
  assigned: number;
  avgMatchDE: number;
  maxAdjDE: number;
  capViolations: number;
  totalNetAreaMm2: number;
  totalConsumeAreaMm2: number;
  materialUsage: Record<string, MaterialUsage>;
  /** 相邻边关系数 */
  adjacencyEdges: number;
}

export interface Plan {
  id: string;
  patternId: string;
  name: string;
  assignments: PlanAssignments;
  config: ArrangeConfig;
  stats: PlanStats | null;
  /** 已确认投料并扣减库存 */
  confirmed: boolean;
  updatedAt: number;
}

export type LacquerKind = 'black' | 'vermilion' | 'clear';
export type LightTemp = 'd65' | 'warm' | 'cool';
export type Quality = 'high' | 'balanced' | 'low';

export interface Settings {
  deltaECap: number;
  refAngleDeg: number;
  wasteRate: number;
  /** SVG 自动拆片的最大边长 mm */
  maxPieceMm: number;
  /** SVG 用户单位 -> mm 比例 */
  mmPerUnit: number;
  autoRotate: boolean;
  rotateSpeed: number;
  quality: Quality;
  baseLacquer: LacquerKind;
  showIds: boolean;
  lightAzDeg: number;
  lightElDeg: number;
  lightTemp: LightTemp;
  /** 渲染分辨率缩放上限系数由 quality 决定 */
  seedVersion: number;
}

export interface StockLog {
  id: string;
  at: number;
  patternId: string;
  planId: string;
  materialId: string;
  /** 面积变动 mm²（负为扣减） */
  deltaAreaMm2: number;
  kind: 'deduct' | 'restock' | 'adjust';
  note: string;
}

export interface AppData {
  materials: Material[];
  patterns: Pattern[];
  plans: Plan[];
  logs: StockLog[];
  settings: Settings;
}

export const CATEGORY_META: Record<CategoryId, { label: string; short: string; desc: string }> = {
  abalone: { label: '鲍鱼贝', short: '鲍', desc: 'Haliotis，绿蓝粉多色虹彩，干涉阶次丰富' },
  luminous: { label: '夜光贝', short: '夜', desc: '夜光螺/蝾螺，深绿金调，层纹细密' },
  pearl: { label: '珍珠母', short: '珠', desc: '珍珠贝母，银白柔光伴粉金晕彩' },
};

export const DEFAULT_ARRANGE_CONFIG: ArrangeConfig = {
  deltaECap: 10,
  refAngleDeg: 22,
  colorWeight: 1.0,
  smoothWeight: 1.4,
  textureWeight: 0.6,
  inventoryAware: true,
};

export const DEFAULT_SETTINGS: Settings = {
  deltaECap: 10,
  refAngleDeg: 22,
  wasteRate: 0.16,
  maxPieceMm: 15,
  mmPerUnit: 1,
  autoRotate: true,
  rotateSpeed: 0.35,
  quality: 'high',
  baseLacquer: 'black',
  showIds: false,
  lightAzDeg: 25,
  lightElDeg: 58,
  lightTemp: 'd65',
  seedVersion: 1,
};
