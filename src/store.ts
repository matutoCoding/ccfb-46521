// 全局应用状态：加载/播种 IndexedDB，提供数据操作与订阅
import {
  STORE,
  dbGetAll,
  dbPut,
  dbPutMany,
  dbDelete,
  dbClear,
  kvGet,
  kvSet,
  loadSettings,
} from './db';
import { buildSeedData } from './core/seed';
import { runArrangement } from './core/arrange';
import { DEFAULT_ARRANGE_CONFIG, DEFAULT_SETTINGS } from './types';
import type {
  AppData,
  Material,
  Pattern,
  Plan,
  StockLog,
  Settings,
  ArrangeConfig,
} from './types';

type Listener = () => void;

export class AppStore {
  data: AppData = {
    materials: [],
    patterns: [],
    plans: [],
    logs: [],
    settings: { ...DEFAULT_SETTINGS },
  };
  ready: Promise<void>;
  private listeners = new Set<Listener>();
  private seedInfo: { materials: number; patterns: number; pieces: number } | null = null;

  constructor() {
    this.ready = this.init();
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(): void {
    for (const fn of this.listeners) fn();
  }

  getSeedInfo() {
    return this.seedInfo;
  }

  private async init(): Promise<void> {
    const [materials, patterns, plans, logs, settings, seeded] = await Promise.all([
      dbGetAll<Material>(STORE.materials),
      dbGetAll<Pattern>(STORE.patterns),
      dbGetAll<Plan>(STORE.plans),
      dbGetAll<StockLog>(STORE.logs),
      loadSettings(),
      kvGet<boolean>('seeded-v1', false),
    ]);
    this.data = { materials, patterns, plans, logs, settings };
    if (!seeded || materials.length === 0 || patterns.length === 0) {
      await this.seed();
    }
    this.emit();
  }

  /** 首次播种：内置贝料 + 两个纹样 + 每个纹样的默认排片方案 */
  async seed(): Promise<void> {
    const seed = buildSeedData(this.data.settings.refAngleDeg ?? 22, this.data.settings.maxPieceMm ?? 15);
    const cfg: ArrangeConfig = {
      ...DEFAULT_ARRANGE_CONFIG,
      deltaECap: this.data.settings.deltaECap ?? DEFAULT_ARRANGE_CONFIG.deltaECap,
      refAngleDeg: this.data.settings.refAngleDeg ?? DEFAULT_ARRANGE_CONFIG.refAngleDeg,
    };
    const now = Date.now();
    const plans: Plan[] = [];
    for (const p of seed.patterns) {
      const res = runArrangement(p, seed.materials, cfg);
      plans.push({
        id: `plan-${p.id}`,
        patternId: p.id,
        name: `${p.name} · 默认排片`,
        assignments: res.assignments,
        config: cfg,
        stats: res.stats,
        confirmed: false,
        updatedAt: now,
      });
    }
    await dbPutMany(STORE.materials, seed.materials);
    await dbPutMany(STORE.patterns, seed.patterns);
    await dbPutMany(STORE.plans, plans);
    await kvSet('seeded-v1', true);
    this.data.materials = seed.materials;
    this.data.patterns = seed.patterns;
    this.data.plans = plans;
    this.seedInfo = {
      materials: seed.materials.length,
      patterns: seed.patterns.length,
      pieces: seed.patterns.reduce((s, p) => s + p.pieces.length, 0),
    };
  }

  // ---------- 材料 ----------
  async saveMaterial(m: Material): Promise<void> {
    m.updatedAt = Date.now();
    const i = this.data.materials.findIndex((x) => x.id === m.id);
    if (i >= 0) this.data.materials[i] = m;
    else this.data.materials.push(m);
    await dbPut(STORE.materials, m);
    this.emit();
  }

  async deleteMaterial(id: string): Promise<void> {
    this.data.materials = this.data.materials.filter((m) => m.id !== id);
    await dbDelete(STORE.materials, id);
    this.emit();
  }

  async adjustStock(materialId: string, deltaAreaMm2: number, note: string, kind: StockLog['kind'] = 'adjust'): Promise<void> {
    const m = this.data.materials.find((x) => x.id === materialId);
    if (!m) return;
    m.stockAreaMm2 = Math.max(0, m.stockAreaMm2 + deltaAreaMm2);
    await dbPut(STORE.materials, m);
    const log: StockLog = {
      id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      at: Date.now(),
      patternId: '',
      planId: '',
      materialId,
      deltaAreaMm2,
      kind,
      note,
    };
    this.data.logs.unshift(log);
    await dbPut(STORE.logs, log);
    this.emit();
  }

  // ---------- 纹样 ----------
  async savePattern(p: Pattern): Promise<void> {
    const i = this.data.patterns.findIndex((x) => x.id === p.id);
    if (i >= 0) this.data.patterns[i] = p;
    else this.data.patterns.push(p);
    await dbPut(STORE.patterns, p);
    this.emit();
  }

  async deletePattern(id: string): Promise<void> {
    this.data.patterns = this.data.patterns.filter((p) => p.id !== id);
    this.data.plans = this.data.plans.filter((p) => p.patternId !== id);
    await dbDelete(STORE.patterns, id);
    const plan = this.data.plans.find((p) => p.patternId === id);
    if (plan) await dbDelete(STORE.plans, plan.id);
    this.emit();
  }

  // ---------- 方案 ----------
  getPlan(patternId: string): Plan | undefined {
    return this.data.plans.find((p) => p.patternId === patternId);
  }

  async savePlan(plan: Plan): Promise<void> {
    plan.updatedAt = Date.now();
    const i = this.data.plans.findIndex((p) => p.id === plan.id);
    if (i >= 0) this.data.plans[i] = plan;
    else this.data.plans.push(plan);
    await dbPut(STORE.plans, plan);
    this.emit();
  }

  async deletePlan(id: string): Promise<void> {
    this.data.plans = this.data.plans.filter((p) => p.id !== id);
    await dbDelete(STORE.plans, id);
    this.emit();
  }

  // ---------- 设置 ----------
  async updateSettings(patch: Partial<Settings>): Promise<void> {
    this.data.settings = { ...this.data.settings, ...patch };
    await kvSet('settings', this.data.settings);
    this.emit();
  }

  // ---------- 投料扣减 / 撤销 ----------
  /** 确认投料：按方案用料（含损耗）扣减库存并写流水。返回错误信息（库存不足时） */
  confirmDeduction(planId: string): { ok: boolean; error?: string } {
    const plan = this.data.plans.find((p) => p.id === planId);
    if (!plan) return { ok: false, error: '方案不存在' };
    if (plan.confirmed) return { ok: false, error: '该方案已确认扣减' };
    const usage = plan.stats?.materialUsage ?? {};
    for (const [mid, u] of Object.entries(usage)) {
      const m = this.data.materials.find((x) => x.id === mid);
      if (!m) return { ok: false, error: `用料 ${mid} 已不在贝料库` };
      if (m.stockAreaMm2 + 1e-6 < u.consumeAreaMm2) {
        return { ok: false, error: `「${m.name}」库存不足：需 ${Math.round(u.consumeAreaMm2)} mm²，现存 ${Math.round(m.stockAreaMm2)} mm²` };
      }
    }
    const now = Date.now();
    const logs: StockLog[] = [];
    for (const [mid, u] of Object.entries(usage)) {
      const m = this.data.materials.find((x) => x.id === mid)!;
      m.stockAreaMm2 -= u.consumeAreaMm2;
      logs.push({
        id: `log-${now}-${mid}`,
        at: now,
        patternId: plan.patternId,
        planId: plan.id,
        materialId: mid,
        deltaAreaMm2: -u.consumeAreaMm2,
        kind: 'deduct',
        note: `投料扣减 · ${plan.name}（净 ${Math.round(u.netAreaMm2)} + 损耗）`,
      });
    }
    plan.confirmed = true;
    this.data.logs.unshift(...logs);
    // 持久化（异步但不阻塞 UI；调用方无需 await）
    void dbPutMany(STORE.materials, this.data.materials);
    void dbPutMany(STORE.logs, logs);
    void dbPut(STORE.plans, plan);
    this.emit();
    return { ok: true };
  }

  /** 撤销扣减：把已扣面积退回库存并写反向流水 */
  reverseDeduction(planId: string): void {
    const plan = this.data.plans.find((p) => p.id === planId);
    if (!plan || !plan.confirmed) return;
    const usage = plan.stats?.materialUsage ?? {};
    const now = Date.now();
    const logs: StockLog[] = [];
    for (const [mid, u] of Object.entries(usage)) {
      const m = this.data.materials.find((x) => x.id === mid);
      if (m) m.stockAreaMm2 += u.consumeAreaMm2;
      logs.push({
        id: `log-rev-${now}-${mid}`,
        at: now,
        patternId: plan.patternId,
        planId: plan.id,
        materialId: mid,
        deltaAreaMm2: u.consumeAreaMm2,
        kind: 'restock',
        note: `撤销投料扣减 · ${plan.name}`,
      });
    }
    plan.confirmed = false;
    this.data.logs.unshift(...logs);
    void dbPutMany(STORE.materials, this.data.materials);
    void dbPutMany(STORE.logs, logs);
    void dbPut(STORE.plans, plan);
    this.emit();
  }

  // ---------- 数据管理 ----------
  exportJson(): string {
    return JSON.stringify(
      { app: 'luodian-mop-system', version: 1, exportedAt: new Date().toISOString(), data: this.data },
      null,
      2,
    );
  }

  async importJson(text: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const obj = JSON.parse(text);
      const d: AppData = obj.data ?? obj;
      if (!Array.isArray(d.materials) || !Array.isArray(d.patterns)) {
        return { ok: false, error: '文件结构不正确：缺少 materials/patterns' };
      }
      await dbClear(STORE.materials);
      await dbClear(STORE.patterns);
      await dbClear(STORE.plans);
      await dbClear(STORE.logs);
      await dbPutMany(STORE.materials, d.materials);
      await dbPutMany(STORE.patterns, d.patterns);
      await dbPutMany(STORE.plans, d.plans ?? []);
      await dbPutMany(STORE.logs, d.logs ?? []);
      if (d.settings) await kvSet('settings', d.settings);
      this.data = {
        materials: d.materials,
        patterns: d.patterns,
        plans: d.plans ?? [],
        logs: d.logs ?? [],
        settings: { ...DEFAULT_SETTINGS, ...d.settings },
      };
      await kvSet('seeded-v1', true);
      this.emit();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async resetToSeed(): Promise<void> {
    await dbClear(STORE.materials);
    await dbClear(STORE.patterns);
    await dbClear(STORE.plans);
    await dbClear(STORE.logs);
    await kvSet('seeded-v1', false);
    this.data = { ...this.data, materials: [], patterns: [], plans: [], logs: [] };
    await this.seed();
  }
}

export const store = new AppStore();
