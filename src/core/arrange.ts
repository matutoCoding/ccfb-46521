// 自动排片引擎
// 目标：为每枚片选择贝料品种，使
//   1) 与纹样目标色（SVG fill）在参考视角下 ΔE76 尽量小（色相过渡）；
//   2) 相邻片（边界距离 ≤ tol）所用贝料的参考色 ΔE 不超过用户上限 cap；
//   3) 纹理疏密/走向与片形匹配（textureWeight）；
//   4) 库存面积约束（inventoryAware）。
// 方法：按纹样生成顺序的贪心约束分配 + 多轮局部交换优化；
//       用户手动锁定（换片/旋转/翻面）的片在重排时保持不变。

import type {
  Pattern,
  Material,
  PlanAssignments,
  Assignment,
  ArrangeConfig,
  PlanStats,
} from '../types';
import { buildAdjacency, type AdjacencyGraph } from './geometry';
import {
  deltaE76,
  hexToLab,
  materialSignatureLab,
} from './optics';

export const ADJ_TOL_MM = 1.6;
const CAP_PENALTY = 1000;
const TEX_K = 6;

export interface ArrangeResult {
  assignments: PlanAssignments;
  stats: PlanStats;
  graph: AdjacencyGraph;
}

export function getGraph(pattern: Pattern): AdjacencyGraph {
  return buildAdjacency(pattern.pieces, ADJ_TOL_MM);
}

function idealGrainSpacing(p: { bbox: { w: number; h: number } }): number {
  const long = Math.max(p.bbox.w, p.bbox.h);
  return Math.max(0.5, Math.min(2.4, long / 16 + 0.45));
}

interface Scorer {
  sig: Map<string, [number, number, number]>;
  targetLab: Map<string, [number, number, number]>;
  materials: Map<string, Material>;
  matIndex: Map<string, number>;
  /** 材料间参考色 ΔE 矩阵（n×n，行优先） */
  deMatrix: Float64Array;
}

function makeScorer(pattern: Pattern, materials: Material[], refAngle: number): Scorer {
  const sig = new Map<string, [number, number, number]>();
  const mm = new Map<string, Material>();
  const matIndex = new Map<string, number>();
  materials.forEach((m, i) => {
    sig.set(m.id, materialSignatureLab(m, refAngle));
    mm.set(m.id, m);
    matIndex.set(m.id, i);
  });
  const n = materials.length;
  const deMatrix = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = i; j < n; j++) {
      const d = deltaE76(sig.get(materials[i].id)!, sig.get(materials[j].id)!);
      deMatrix[i * n + j] = d;
      deMatrix[j * n + i] = d;
    }
  }
  const targetLab = new Map<string, [number, number, number]>();
  for (const p of pattern.pieces) targetLab.set(p.id, hexToLab(p.targetColor));
  return { sig, targetLab, materials: mm, matIndex, deMatrix };
}

function pairDE(sc: Scorer, a: string, b: string): number {
  const ia = sc.matIndex.get(a);
  const ib = sc.matIndex.get(b);
  if (ia === undefined || ib === undefined) return 0;
  return sc.deMatrix[ia * (sc.matIndex.size) + ib];
}

/** 单片在给定分配下的代价（含相邻约束罚项） */
function pieceCost(
  pieceId: string,
  matId: string,
  assignments: PlanAssignments,
  graph: AdjacencyGraph,
  sc: Scorer,
  cfg: ArrangeConfig,
  usedArea: Map<string, number>,
): number {
  const target = sc.targetLab.get(pieceId)!;
  const sig = sc.sig.get(matId)!;
  const m = sc.materials.get(matId)!;
  const p = pieceById.get(pieceId)!;
  let cost = cfg.colorWeight * deltaE76(target, sig);

  const edges = graph.neighbors.get(pieceId) ?? [];
  let nbCount = 0;
  let smoothSum = 0;
  for (const e of edges) {
    const nb = assignments[e.otherId];
    if (!nb) continue;
    nbCount++;
    const de = pairDE(sc, matId, nb.materialId);
    smoothSum += de;
    if (de > cfg.deltaECap) cost += CAP_PENALTY + (de - cfg.deltaECap) * 20;
  }
  // 用邻边平均色差，避免边多的片平滑项权重失控而牺牲目标色匹配
  if (nbCount > 0) cost += cfg.smoothWeight * (smoothSum / nbCount);

  // 纹理疏密匹配
  cost += cfg.textureWeight * TEX_K * Math.abs(m.grainSpacingMm - idealGrainSpacing(p));

  // 库存约束
  if (cfg.inventoryAware) {
    const area = p.areaMm2 * (1 + m.wasteRate);
    const used = usedArea.get(matId) ?? 0;
    if (used + area > m.stockAreaMm2) cost += CAP_PENALTY * 0.5;
  }
  return cost;
}

// 模块级查找表（由 runArrangement 设置，避免逐层传参）
let pieceById = new Map<string, Pattern['pieces'][number]>();

export function computeStats(
  pattern: Pattern,
  assignments: PlanAssignments,
  materials: Material[],
  cfg: ArrangeConfig,
  graph?: AdjacencyGraph,
): PlanStats {
  const g = graph ?? getGraph(pattern);
  const sig = new Map<string, [number, number, number]>();
  const mm = new Map<string, Material>();
  for (const m of materials) {
    sig.set(m.id, materialSignatureLab(m, cfg.refAngleDeg));
    mm.set(m.id, m);
  }
  let matchSum = 0;
  let assigned = 0;
  const usage: PlanStats['materialUsage'] = {};
  for (const p of pattern.pieces) {
    const a = assignments[p.id];
    if (!a) continue;
    assigned++;
    matchSum += a.matchDE ?? 0;
    const m = mm.get(a.materialId);
    if (!m) continue;
    const u = (usage[a.materialId] ??= { pieces: 0, netAreaMm2: 0, consumeAreaMm2: 0 });
    u.pieces++;
    u.netAreaMm2 += p.areaMm2;
    u.consumeAreaMm2 += p.areaMm2 * (1 + m.wasteRate);
  }
  let maxAdjDE = 0;
  let violations = 0;
  const counted = new Set<string>();
  for (const [pid, edges] of g.neighbors) {
    for (const e of edges) {
      const key = pid < e.otherId ? `${pid}|${e.otherId}` : `${e.otherId}|${pid}`;
      if (counted.has(key)) continue;
      counted.add(key);
      const a = assignments[pid];
      const b = assignments[e.otherId];
      if (!a || !b) continue;
      const sa = sig.get(a.materialId);
      const sb = sig.get(b.materialId);
      if (!sa || !sb) continue;
      const de = deltaE76(sa, sb);
      if (de > maxAdjDE) maxAdjDE = de;
      if (de > cfg.deltaECap + 1e-6) violations++;
    }
  }
  const totalNet = pattern.pieces.reduce((s, p) => s + p.areaMm2, 0);
  const totalConsume = Object.values(usage).reduce((s, u) => s + u.consumeAreaMm2, 0);
  return {
    pieceCount: pattern.pieces.length,
    assigned,
    avgMatchDE: assigned ? matchSum / assigned : 0,
    maxAdjDE,
    capViolations: violations,
    totalNetAreaMm2: totalNet,
    totalConsumeAreaMm2: totalConsume,
    materialUsage: usage,
    adjacencyEdges: g.edgeCount,
  };
}

export function runArrangement(
  pattern: Pattern,
  materials: Material[],
  cfg: ArrangeConfig,
  existing?: PlanAssignments,
): ArrangeResult {
  const graph = getGraph(pattern);
  const sc = makeScorer(pattern, materials, cfg.refAngleDeg);
  pieceById = new Map(pattern.pieces.map((p) => [p.id, p]));

  const assignments: PlanAssignments = {};
  const usedArea = new Map<string, number>();

  // 1) 先恢复用户锁定片
  for (const p of pattern.pieces) {
    const ex = existing?.[p.id];
    if (ex?.locked && materials.some((m) => m.id === ex.materialId)) {
      assignments[p.id] = { ...ex, matchDE: deltaE76(sc.targetLab.get(p.id)!, sc.sig.get(ex.materialId)!) };
      const m = sc.materials.get(ex.materialId)!;
      usedArea.set(ex.materialId, (usedArea.get(ex.materialId) ?? 0) + p.areaMm2 * (1 + m.wasteRate));
    }
  }

  // 2) 贪心分配未锁定片
  for (const p of pattern.pieces) {
    if (assignments[p.id]) continue;
    let bestMat = materials[0]?.id ?? '';
    let bestCost = Infinity;
    for (const m of materials) {
      const cost = pieceCost(p.id, m.id, assignments, graph, sc, cfg, usedArea);
      if (cost < bestCost) {
        bestCost = cost;
        bestMat = m.id;
      }
    }
    const target = sc.targetLab.get(p.id)!;
    const matchDE = deltaE76(target, sc.sig.get(bestMat)!);
    assignments[p.id] = { materialId: bestMat, rotation: 0, flip: false, locked: false, matchDE };
    const m = sc.materials.get(bestMat)!;
    usedArea.set(bestMat, (usedArea.get(bestMat) ?? 0) + p.areaMm2 * (1 + m.wasteRate));
  }

  // 3) 局部交换优化（仅未锁定片）
  for (let pass = 0; pass < 3; pass++) {
    let improved = false;
    for (const p of pattern.pieces) {
      const cur = assignments[p.id];
      if (cur.locked) continue;
      const curCost = pieceCost(p.id, cur.materialId, assignments, graph, sc, cfg, usedArea);
      let bestMat = cur.materialId;
      let bestCost = curCost;
      for (const m of materials) {
        if (m.id === cur.materialId) continue;
        const cost = pieceCost(p.id, m.id, assignments, graph, sc, cfg, usedArea);
        if (cost < bestCost - 1e-6) {
          bestCost = cost;
          bestMat = m.id;
        }
      }
      if (bestMat !== cur.materialId) {
        assignments[p.id] = {
          ...cur,
          materialId: bestMat,
          matchDE: deltaE76(sc.targetLab.get(p.id)!, sc.sig.get(bestMat)!),
        };
        improved = true;
      }
    }
    if (!improved) break;
  }

  const stats = computeStats(pattern, assignments, materials, cfg, graph);
  return { assignments, stats, graph };
}

/** 手动换片（标记锁定，保留旋转/翻面） */
export function manualSwap(
  pattern: Pattern,
  assignments: PlanAssignments,
  pieceId: string,
  materialId: string,
  materials: Material[],
  cfg: ArrangeConfig,
): void {
  const p = pattern.pieces.find((x) => x.id === pieceId)!;
  const cur: Assignment = assignments[pieceId] ?? {
    materialId,
    rotation: 0,
    flip: false,
    locked: true,
    matchDE: 0,
  };
  const lab = materialSignatureLab(materials.find((m) => m.id === materialId)!, cfg.refAngleDeg);
  assignments[pieceId] = {
    ...cur,
    materialId,
    locked: true,
    matchDE: deltaE76(hexToLab(p.targetColor), lab),
  };
}

export function rotatePiece(assignments: PlanAssignments, pieceId: string, deltaRad: number): void {
  const a = assignments[pieceId];
  if (!a) return;
  a.rotation = (a.rotation + deltaRad) % (Math.PI * 2);
  a.locked = true;
}

export function flipPiece(assignments: PlanAssignments, pieceId: string): void {
  const a = assignments[pieceId];
  if (!a) return;
  a.flip = !a.flip;
  a.locked = true;
}

export function setPieceLock(assignments: PlanAssignments, pieceId: string, locked: boolean): void {
  const a = assignments[pieceId];
  if (a) a.locked = locked;
}

/** 生成切片清单行数据 */
export interface CutRow {
  code: string;
  region: string;
  id: string;
  wMm: number;
  hMm: number;
  areaMm2: number;
  materialName: string;
  materialCategory: string;
  thicknessMm: number;
  layers: number;
  rotationDeg: number;
  flip: boolean;
  matchDE: number;
}

export function buildCutRows(
  pattern: Pattern,
  assignments: PlanAssignments,
  materials: Material[],
): CutRow[] {
  const mm = new Map(materials.map((m) => [m.id, m]));
  return [...pattern.pieces]
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((p) => {
      const a = assignments[p.id];
      const m = a ? mm.get(a.materialId) : undefined;
      let rotDeg = ((a?.rotation ?? 0) * 180) / Math.PI;
      rotDeg = Math.round(((rotDeg % 360) + 360) % 360);
      return {
        code: p.code,
        region: p.region,
        id: p.id,
        wMm: Math.round(p.bbox.w * 10) / 10,
        hMm: Math.round(p.bbox.h * 10) / 10,
        areaMm2: Math.round(p.areaMm2 * 10) / 10,
        materialName: m?.name ?? '（未分配）',
        materialCategory: m ? m.category : '',
        thicknessMm: m?.thicknessMm ?? 0,
        layers: m?.layers ?? 0,
        rotationDeg: rotDeg,
        flip: a?.flip ?? false,
        matchDE: Math.round((a?.matchDE ?? 0) * 10) / 10,
      };
    });
}
