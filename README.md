# 螺钿镶嵌 · 排片与薄膜干涉虹彩预览系统

面向螺钿漆盒生产的浏览器工作台：贝料库管理（鲍鱼贝 / 夜光贝 / 珍珠母，记录厚度与层数）、
SVG 纹样导入与自动拆片、按纹理走向与色相过渡的自动排片（相邻色差上限可设）、
手动换片 / 旋转 / 翻面、**基于真实薄膜（多层膜）干涉公式的 WebGPU 虹彩实时预览**
（视角与光源联动）、切片清单（编号/尺寸/用料）、损耗统计与贝料库存扣减。
所有方案与数据持久化在浏览器 IndexedDB，零运行时第三方依赖。

## 快速开始

```bash
npm install        # 已安装过可跳过
npm run dev        # 开发服务器 http://127.0.0.1:5180 （若端口被占用会自动顺延）
npm run build      # tsc 类型检查 + vite 生产构建到 dist/
npm run preview    # 预览构建产物
npm run verify     # Node 核心自检：种子规模/排片约束/干涉公式/三角化（esbuild 打包运行）
npm run smoke      # CDP 驱动本机 Chrome/Edge 无头端到端冒烟（截图输出到 scripts/shots/）
```

首次打开自动播种：**176 个贝料料号**（鲍鱼贝 75 / 夜光贝 61 / 珍珠母 40）、
**2 个内置纹样**（牡丹团花 528 片、缠枝莲 343 片，均 >300），
并为每个纹样生成默认排片方案。数据存于 IndexedDB 库 `luodian-mop-system`；
设置页可导出/导入全部 JSON 备份、一键恢复内置数据。

> 注：本机 5180 端口若被其他项目占用，`vite` 会自动换端口，以终端输出为准；
> 冒烟脚本默认连 `http://127.0.0.1:5181/`，可用 `SMOKE_BASE` / `CDP_PORT` 覆盖。

## 六个页面

| 路由 | 页面 | 主要能力 |
|---|---|---|
| `#/materials` | 贝料库 | 三类料号卡片（0°→70° 干涉色角变条）；厚度 mm / 层数 / 折射率 / 本体色 / 虹彩强度 / 纹理间距 / 库存面积 / 损耗率；新增编辑删除、入库出库、库存流水 |
| `#/patterns` | 纹样 | 内置纹样卡片与 SVG 缩略图；导入 SVG（文件/拖拽/粘贴），DOMParser 解析 path/rect/circle/ellipse/polygon（含贝塞尔/弧展平、transform、颜色规范化），按最大边长递归裁剪拆片；重新拆分、下载 SVG、删除 |
| `#/arrange/:id` | 自动排片 | Canvas 2D 工作台：缩放/平移/点选；ΔE 上限、参考视角、纹理权重滑块；贪心约束分配 + 局部交换优化；邻接图（边界距离 ≤1.6mm 空间网格宽相）；超差边红色高亮与点击定位；单片换料（按类别分组下拉）、±15°/90° 旋转、翻面、锁定（重排保留）；快捷键 R/F |
| `#/preview/:id` | 虹彩预览 | **WebGPU/WGSL** 单合并网格单次绘制 528 片（约 1.28 万三角形 / 2 draw call）；WGSL 内传递矩阵多层膜干涉 + CIE 光谱积分；轨道视角/自动俯仰摆动、光源方位/高度/色温（D65/暖/冷）、黑漆/朱漆/透明漆、三档画质；实时 FPS 与 4 秒性能自检；点选贝片显示该料实时干涉色；Bragg 级次-视角公式曲线图 |
| `#/cutlist/:id` | 切片清单 | 每片编号/部位/宽高/面积/用料（料号/厚度/层数）/纹理角/正反面/ΔE；搜索与类别筛选；**导出 CSV（带 BOM，Excel 直开）**、导出按 mm 实际尺寸的切割 SVG、打印样式；用料-损耗-库存条形汇总；确认投料按含损耗面积扣库存并写流水，可撤销退料；刷新后持久化 |
| `#/settings` | 设置 | 排片/预览默认参数；WebGPU 适配器与存储状态；JSON 全量备份/导入；恢复内置测试数据；物理模型说明 |

## 薄膜干涉着色模型（核心）

贝母珍珠层是文石片层（n≈1.52–1.65）与有机质层（n≈1.38）交替的周期多层膜。
每枚贝料记录 `thicknessMm`（贝片厚度）与 `layers`（片层数），推导片层周期

```
dP = thicknessMm × 10^6 / layers   (nm)
每个周期 = 0.82·dP 文石 + 0.18·dP 有机质；有效相干周期数 N = clamp(round(layers/80), 4, 16)
```

CPU 参考实现（`src/core/optics.ts`）与 WGSL 着色器（`src/webgpu/shader.ts`）使用
**同一套公式与同一份光谱数据**（`src/core/cmfData.ts`，由 `scripts/gen-cmf.mjs`
从 CVRL CIE 1931 2° 配色函数 1nm 表与 CIE D65 表生成的 380–780nm / 5nm 网格）：

1. Snell 折射逐层求角；s/p 偏振分别计算导纳 `η = n·cosθ`（s）/ `n/cosθ`（p）；
2. 单层特征矩阵 `M_j = [[cosδ, i·sinδ/η],[i·η·sinδ, cosδ]]`，`δ = 2π·n·d·cosθt/λ`；
3. 传递矩阵连乘后由输入导纳 `Y=C/B` 得振幅反射率 `r=(η0−Y)/(η0+Y)`，`R=|r|²`，s/p 平均；
4. 光谱 `R(λ)·D65(λ)·CMF(λ)` 梯形积分 → 归一化 XYZ → linear sRGB → Lab（ΔE76 用于排片）；
5. 视角/光源变化改变半角等效入射角 θ，相位与 Bragg 条件
   `2(nA·dA·cosθA + nO·dO·cosθO) = m·λ` 使主峰蓝移——即「一转角度虹彩变色」的公式来源。

排片配色签名固定在参考视角（默认 22°，可调）D65 正面 Lab；预览中 θ 取自视线-光源半向量，
因此视角拖拽与光源移动都会驱动颜色变化。WebGPU 不可用或初始化超时（9s）时，
自动回退 Canvas2D 渲染器（`src/render/canvasPreview.ts`），每料号每帧用同一 CPU 光学模型配色，
功能与色相一致。

**自检实测（`npm run verify`）**：固定干涉级次追踪下，光谱实测峰与 Bragg 预测误差 ≤1.1%；
某料 0°→60° 预测峰 453→376nm（蓝移 77nm，70° 达 92nm）；176 个料号随角度均有显著色差。

## 自动排片算法（`src/core/arrange.ts`）

- 邻接图：所有片多边形入空间网格，边界最小距离 ≤1.6mm 记为相邻（共边/漆缝/叠压）；
- 候选代价 = `colorWeight·ΔE(目标色, 料号签名)` + `smoothWeight·邻边平均ΔE`
  + 超 cap 重罚 `1000 + (ΔE−cap)·20` + `textureWeight·6·|纹理间距−片形理想间距|`
  + 库存面积约束罚项；
- 贪心按纹样生成顺序分配（锁定片优先保留），随后 3 轮逐片局部交换优化；
- 种子纹样的目标色由「Lab 平滑色相梯 + 空间色场 + 邻接图轻平滑重着色」生成，
  默认方案在 cap=10 下 2903 条邻边仅 3 条超差（0.1%）、平均目标 ΔE≈5.7、用 16 个料号。

## 性能设计（300+ 片实时 ≥30 FPS）

- 全部贝片几何合并为**单个顶点缓冲、单次 draw call**；每片参数（d/n/周期数/纹理角/本体色/
  翻面/选中）放一个 storage buffer，顶点带 pieceIndex；漆底第二个 draw call；
- 片元着色器光谱采样数按画质档 26/18/12，传递矩阵循环上限 16 周期；
- 分辨率缩放与 DPR 上限分档（高 1.0/1.75、均衡 0.85/1.3、流畅 0.75/1）；
- CPU 侧料号颜色签名缓存；Canvas2D 兜底每帧每料号只算一次；
- 无头 Chrome（NVIDIA Ampere）端到端冒烟：WebGPU 528 片稳定 **60 FPS（vsync）**，
  4 秒自检平均 59.8 / 1% 低帧 58.5；Canvas2D 兜底同样约 60 FPS。

## 数据模型（IndexedDB `luodian-mop-system` v1）

- `materials`：`Material`（id、name、category、thicknessMm、layers、nFilm、nSub、bodyColor、
  iridStrength、grainSpacingMm、stockAreaMm2、wasteRate、builtin、时间戳）
- `patterns`：`Pattern`（id、name、svg、widthMm/heightMm、`Piece[]`：code/region/polygon/
  centroid/bbox/areaMm2/targetColor/flowAngle/shapeIndex、importOpts）
- `plans`：`Plan`（patternId、`assignments: Record<pieceId, Assignment{materialId,rotation,flip,locked,matchDE}>`、
  config、`PlanStats`（用量/面积/ΔE/违约/邻接边）、confirmed）
- `logs`：`StockLog`（扣减/退料/调整，面积变动、关联方案、时间）
- `kv`：`settings`、`seeded-v1`

## 目录结构

```
src/
  main.ts              启动、Hash 路由、顶栏
  styles.css           大漆/螺钿主题
  types.ts             领域模型与默认配置
  db.ts                IndexedDB 封装
  store.ts             响应式状态、播种、扣减/导入导出/重置
  lib/                 dom(h/modal/toast)、icons、math3d(矩阵/轨道相机/射线)
  core/
    cmfData.ts         CIE/D65 光谱表（生成）
    optics.ts          多层膜传递矩阵 + CIE 积分 + Lab/ΔE + 角度扫描/Bragg 校验
    geometry.ts        多边形/耳切三角化/path 展平/裁剪拆片/邻接图
    svgImport.ts       浏览器 SVG→Shape
    seed.ts            176 料色相梯 + 牡丹/缠枝莲生成 + 图平滑着色
    arrange.ts         排片引擎/统计/清单行
  webgpu/shader.ts     WGSL（薄膜干涉+漆底）
  webgpu/renderer.ts   WebGPU 渲染器
  render/              Canvas2D 兜底 + 工厂
  pages/               materials/patterns/arrange/preview/cutlist/settings
scripts/
  gen-cmf.mjs          光谱表生成（数据源下载后运行）
  verify.ts            核心自检（npm run verify）
  browser-smoke.mjs    CDP 端到端冒烟（npm run smoke）
  wgpu-probe.mjs / angle-shots.mjs  WebGPU 专项探针与多角度截图
```

## 浏览器要求

- 推荐最新 Chrome/Edge（Windows/macOS）支持 WebGPU；本机验证环境为 Chrome 158 + NVIDIA Ampere。
- 无 WebGPU 时自动使用 Canvas2D 渲染（同一光学模型），排片/清单/数据等全部功能不受影响。
- 数据仅存于本地浏览器 IndexedDB；清除站点数据会删除方案，可用设置页 JSON 备份/恢复。
