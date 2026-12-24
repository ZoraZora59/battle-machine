# AGENTS.md — Battle Machine (钢铁战车大擂台)

## 项目概览
- 2D 横版自定义机器战车对战游戏，原创 IP，致敬街机重钢漫画机械质感（粗黑墨线描边、圆润铆接装甲、锯齿战轮、夸张橙黑漫画爆炸、开放舱口卡通驾驶员、战火工业废墟）。
- **严禁使用** 任何第三方原作标题、Logo 或原版角色名/徽标；统一使用 `Battle Machine` / `钢铁战车大擂台`。
- 技术栈：Vite 6 + TypeScript 5 (`strict: true`) + HTML5 Canvas 2D（逻辑分辨率 `1280×720`）+ 原生现代 HTML/CSS + Web Audio API + Vitest。

## 目录结构与分工边界
- `src/shared/` — 领域契约与共享数据层：
  - `types.ts` — 领域模型、快照、事件、存档类型（`SAVE_VERSION = 2`）与逻辑画布常量
  - `contracts.ts` — `GameSessionLike`、`CanvasRendererLike`、`AudioControllerLike` 接口契约
  - `partsCatalog.ts` — 车体×6、底盘×6、主武器×7、副装具×7、涂装×8、驾驶员×5、预置徽章、预置蓝图×7 及解锁判定
  - `upgrades.ts` — 26 件战斗部件 Lv.1–6 成长曲线与 Lv.3/Lv.6 机制里程碑、PVP 10 点 DIY 预算
  - `synergies.ts` — 6 大套装羁绊定义与计算
  - `chips.ts` — 18 张战地三选一芯片与 6 个每日挑战词条/确定性种子
  - `progression.ts` — 7 阶军衔等级曲线、24 枚战勋成就与 15 种循环战术悬赏
  - `stats.ts` — 纯函数 `computeCombatStats`、车库归一化对比条 `normalizeCombatStats`
  - `stages.ts` — PVE/PVP 规则常量、5 个 PVE 关卡（含随机暗门与多阶段 BOSS）、5 张 PVP 镜像对称单屏大擂台
  - `storage.ts` — 安全 `localStorage` 存档管理（v1→v2 无损迁移；无 `window` 时自动回退内存，便于 Vitest 单测）
  - `index.ts` — 统一导出入口
- `src/engine/` — 游戏核心仿真与循环：物理、冰面/气流/Dash/Overdrive、弹道、近战/掀翻/电锯/喷火/牵引/EMP/哨戒炮、PVE 战区与暗门、多阶段 BOSS、PVP 护盾与骤死赛、街机模式（`arcadeModes.ts`：无尽/首领车轮战/新兵演习/试驾靶场）、AI。
- `src/render/` — Canvas 2D 渲染与 Web Audio 音频：战车分层装配、徽章渲染、爆炸/火花 VFX、视差背景与生态粒子、程序化 46 类音效与 13 首 BGM。
- `src/ui/` + `src/main.ts` + `index.html` — 外壳界面与路由：标题页、新兵演习引导、街机中心、战勋档案、改装车库、徽章工坊、选关/选场、战斗 HUD、芯片三选一弹窗与结算页。
- `server/` — Node.js + `ws` 权威 60Hz 联机房间服与 `/health` 健康检查。
- `public/assets/art/` — 11 张 1280×720 原画（`title-bg.png` + 5 张 PVE 关卡 + 5 张 PVP 擂台）。
- `tests/` — Vitest 单元测试与契约/联机集成测试。

## 极简 UI 铁律
- `Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.`
- 按钮、卡片、HUD 仅保留关键标题、图标、数值与操作提示，禁止堆砌说明性小字和冗余副标题。

## 核心模式规则
- **PVE 横版过关**：短弹药恢复 + 储备弹药、可拾取道具与补给箱、无护盾、无时间限制、3 战区 + Zone 0/1 随机暗门直通 BOSS。
- **PVP 单屏大擂台**：
  - **欢乐道具（`party`，UI 默认）**：14 种零额外按键道具、降落伞空投箱（含黄金礼盒与血量救援空投）、5 大全场事件、4 次不可再生护盾、90 秒倒计时 + 20 秒骤死赛。
  - **经典竞技（`classic`）**：长弹药恢复 + 零储备、无道具无补给箱、固定 3 次不可再生护盾、90 秒倒计时 + 15 秒骤死赛。

## 游戏性改动实机试玩验收规程（强制 ≥3 局）
- 任何涉及玩法规则、道具/武器/技能、手感物理、AI、数值平衡、关卡/擂台机关或多人联机机制的改动，**严禁仅靠单元测试或静态页面截图交付**；必须使用真实浏览器（优先 `ego-browser`）进入实际运行态**完整试玩至少 3 局**。
- 3 局应尽量覆盖不同模式、擂台/关卡与战车配置（例如 1P vs AI、本地 2P/BO3、双标签真实联机），留存关键画面截图并逐张视觉核查可读性、特效残留与节奏手感。
- 试玩发现的体验问题须先修复并再次实机回归验证，再推送上线。
- 交付回复必须附带逐局实机体验报告（配置、耗时/胜负、乐趣点、暴露问题与修复回归结果）。

## 命令与工具链（统一通过 mise 调用 pnpm）
```bash
/Users/zora/.local/bin/mise exec -- pnpm dev
/Users/zora/.local/bin/mise exec -- pnpm typecheck
/Users/zora/.local/bin/mise exec -- pnpm build
/Users/zora/.local/bin/mise exec -- pnpm test
```
- 路径别名：`@shared/*`, `@engine/*`, `@render/*`, `@ui/*`。
- 提交前必须保证 `typecheck` 与 `build` 零错误。

## 上线部署 SOP（每次推送代码后必须执行）

目标站点：`https://battle.zorazora.cn`（`ssh aliyun`，不记录凭证）。每次 `git push` 后必须同步更新线上部署：

1. **本地构建前后端产物**：
   ```bash
   /Users/zora/.local/bin/mise exec -- pnpm build && /Users/zora/.local/bin/mise exec -- pnpm build:server
   ```
2. **同步前端静态产物并修正属主**（保留宝塔 `.user.ini`）：
   ```bash
   rsync -avz --delete --exclude='.user.ini' --no-owner --no-group dist/ aliyun:/www/wwwroot/battle.zorazora.cn/ && ssh aliyun 'chown -R www:www /www/wwwroot/battle.zorazora.cn/index.html /www/wwwroot/battle.zorazora.cn/assets'
   ```
3. **原子替换联机服务端并重启 PM2**：
   ```bash
   scp dist-server/server.mjs aliyun:/www/wwwroot/battle-machine-ws/server.mjs.tmp && ssh aliyun 'mv /www/wwwroot/battle-machine-ws/server.mjs.tmp /www/wwwroot/battle-machine-ws/server.mjs && pm2 startOrRestart /www/wwwroot/battle-machine-ws/ecosystem.config.cjs --update-env && pm2 save'
   ```
4. **线上验收**：
   - `ssh aliyun 'pm2 status battle-machine-ws && pm2 logs battle-machine-ws --lines 15 --nostream'` 确认 `online` 且无异常日志；
   - `curl -fsS https://battle.zorazora.cn/health` 返回 `ok: true`；
   - 线上 `index.html` 与 `dist/index.html` 完全一致，且新哈希 JS/CSS 与新增静态资源均返回 HTTP 200。
