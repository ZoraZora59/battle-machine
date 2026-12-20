# AGENTS.md — Battle Machine (钢铁战车大擂台)

## 项目概览
- 2D 横版自定义机器战车对战游戏，原创 IP，致敬街机重钢漫画机械质感（粗黑墨线描边、圆润铆接装甲、锯齿战轮、夸张橙黑漫画爆炸、开放舱口卡通驾驶员、战火工业废墟）。
- **严禁使用** 任何第三方原作标题、Logo 或原版角色名/徽标；统一使用 `Battle Machine` / `钢铁战车大擂台`。
- 技术栈：Vite 6 + TypeScript 5 (`strict: true`) + HTML5 Canvas 2D（逻辑分辨率 `1280×720`）+ 原生现代 HTML/CSS + Web Audio API + Vitest。

## 目录结构与分工边界
- `src/shared/` — **Phase 0 冻结契约层**（Phase 1 各模块禁止随意改动）：
  - `types.ts` — 领域模型、快照、事件、存档类型与逻辑画布常量
  - `contracts.ts` — `GameSessionLike`、`CanvasRendererLike`、`AudioControllerLike` 接口契约
  - `partsCatalog.ts` — 车体×4、底盘×4、主武器×5、副装具×5、涂装×5、驾驶员×3、预置徽章×5、预置蓝图×5 及解锁判定
  - `stats.ts` — 纯函数 `computeCombatStats`、车库归一化对比条 `normalizeCombatStats`
  - `stages.ts` — PVE/PVP 规则常量、3 个 PVE 关卡（含随机暗门与多阶段 BOSS）、3 张 PVP 单屏大擂台
  - `storage.ts` — 安全 `localStorage` 存档管理（无 `window` 时自动回退内存，便于 Vitest 单测）
  - `index.ts` — 统一导出入口
- `src/engine/` — 游戏核心仿真与循环（`engine-dev` 负责）：物理、弹道、近战/掀翻/电锯/喷火/牵引、PVE 战区与暗门、多阶段 BOSS、PVP 护盾与骤死赛、AI。
- `src/render/` — Canvas 2D 渲染与 Web Audio 音频（`render-dev` 负责）：战车分层装配、徽章渲染、爆炸/火花 VFX、视差废墟背景、程序化音效与 BGM。
- `src/ui/` + `src/main.ts` + `index.html` — 外壳界面与路由（`ui-dev` 负责）：标题页、模式选择、改装车库、徽章工坊、选关/选场、战斗 HUD、结算页。
- `public/assets/art/` — 关卡/擂台背景图（`bg-ruins.png`, `bg-foundry.png`, `bg-fortress.png`, `bg-arena.png` 等）。
- `tests/` — Vitest 单元测试与契约回归。

## 极简 UI 铁律
- `Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.`
- 按钮、卡片、HUD 仅保留关键标题、图标、数值与操作提示，禁止堆砌说明性小字和冗余副标题。

## 核心模式规则
- **PVE 横版过关**：短弹药恢复 + 储备弹药、可拾取道具与补给箱、无护盾、无时间限制、3 战区 + Zone 0/1 随机暗门直通 BOSS。
- **PVP 单屏大擂台**：长弹药恢复 + 零储备、无道具无补给箱、固定 3 次不可再生护盾、90 秒倒计时 + 15 秒骤死赛。

## 命令与工具链（统一通过 mise 调用 pnpm）
```bash
/Users/zora/.local/bin/mise exec -- pnpm dev
/Users/zora/.local/bin/mise exec -- pnpm typecheck
/Users/zora/.local/bin/mise exec -- pnpm build
/Users/zora/.local/bin/mise exec -- pnpm test
```
- 路径别名：`@shared/*`, `@engine/*`, `@render/*`, `@ui/*`。
- 提交前必须保证 `typecheck` 与 `build` 零错误。
