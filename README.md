# Battle Machine · 钢铁战车大擂台

原创 2D 横版自定义机器战车对战游戏，基于 **Vite 6 + TypeScript (`strict`) + HTML5 Canvas 2D (`1280×720`) + Web Audio API** 构建。

## 核心玩法

- **改装车库**：自由组合车体 ×4、行走机构 ×4（含旋转锯齿轮、双联履带、四足步甲、悬浮喷射）、主武器 ×5、近战/副装具 ×5（电锯、液压掀翻铲、冲撞钻、喷火器、电磁牵引钩）、涂装 ×5 与驾驶员 ×3；支持实时动态预览、属性对比条、蓝图保存/复制/删除与沙盒全解锁开关。
- **徽章工坊**：支持纯矢量、16×16 像素手绘与混合模式，含镜像、BFS 油漆桶填充、Bresenham 连笔、右键擦除与撤销/重做，实时涂装至战车装甲与战斗 HUD。
- **多模式战斗**：内置 5 台预置战车、3 个 PVE 多战区关卡（含 `普通`/`老兵` 难度、`S/A/B/C` 结算评级、3 阶段专属地形首领与随机暗门）、3 张独立原画 PVP 单屏大擂台（支持 1P vs AI 三档难度、本地 2P 同屏、**WebSocket 跨设备联机对战**、`3-2-1` 倒计时、`BO1`/`BO3` 赛制与护盾 **完美弹反**）。
- **立体多层次战场**：PVE 与 PVP 全面支持斜坡冲跳、垂直升降梯、横向滑行天车、单向传送带与液压弹射跳板；PVE 额外配备可炸断脚手架、连锁引爆红油桶、可破坏沙袋掩体以及机枪/迫击炮装甲碉堡，选场页小地图与特性筹码直观呈现实战地形差异。
- **程序化音频**：纯 Web Audio API 合成 34 类音效与 9 首街机节奏 BGM，标题页设置与暂停菜单均支持独立 **BGM / SFX 音量滑块** 与一键静音。

## 模式规则对照

| 规则项 | PVE 横版过关 | PVP 单屏大擂台 |
| --- | --- | --- |
| 战场结构 | 3 战区横版推进 + 首领战 | 单屏封闭铁笼擂台 |
| 弹药机制 | 短冷却恢复 + 有限储备弹药 | 长冷却恢复 + 零储备弹药 |
| 道具与补给箱 | 可破坏军需箱与战利品掉落 | 无补给箱、无道具掉落 |
| 护盾 | 无护盾 | 固定 3 次，不可再生 |
| 时限 | 无时间限制 | 90 秒倒计时 + 15 秒骤死赛 |
| 特色机制 | 随机暗门（破锁 / `E` 键）直通 BOSS、`普通`/`老兵` 难度、`S/A/B/C` 评级 | `3-2-1` 倒计时、`BO1`/`BO3` 赛制、完美弹反、1P vs AI / 2P 同屏 / 联机房间码 |

## 操作键位

| 操作 | P1 | P2（本地同屏） | 通用 |
| --- | --- | --- | --- |
| 移动 / 下穿 | `A` `D` / `S` | `←` `→` / `↓` | — |
| 跳跃 | `W` / `Space` | `↑` / `Numpad 0` / `.` | 手柄 `A` / `LB` |
| 主炮开火 | `J` / 鼠标左键（支持鼠标瞄准） | `N` / `Numpad 1` | — |
| 近战 / 副装具 | `K` / 鼠标右键 | `M` / `Numpad 2` | — |
| 开启护盾（PVP） | `L` / `Shift` | `,` / `Numpad 3` | — |
| 进入暗门（PVE） | `E` | — | — |
| 暂停 / 继续 | — | — | `Esc` / `P` |
| 快速重开 | — | — | `R` |
| 切换静音 | — | — | `M`（非 2P 模式） |

## 开发、测试与构建

通过 `mise` 调用 `pnpm`：

```bash
/Users/zora/.local/bin/mise exec -- pnpm install
/Users/zora/.local/bin/mise exec -- pnpm dev
/Users/zora/.local/bin/mise exec -- pnpm dev:server   # 启动本地联机房间服（127.0.0.1:3210/ws）
/Users/zora/.local/bin/mise exec -- pnpm typecheck
/Users/zora/.local/bin/mise exec -- pnpm test
/Users/zora/.local/bin/mise exec -- pnpm build
/Users/zora/.local/bin/mise exec -- pnpm build:server
/Users/zora/.local/bin/mise exec -- pnpm preview
```

## 目录结构

```text
battle-machine/
├── public/assets/art/   # 主视觉与 7 张背景原画（title-bg / bg-ruins / bg-foundry / bg-fortress / bg-arena / bg-arena-furnace / bg-arena-dock）
├── server/              # Node.js + ws 权威 60Hz 联机房间服与 /health 健康检查
├── src/shared/          # 领域类型、模块契约、配件目录、属性计算、几何/关卡规则、存档与联机协议
├── src/net/             # 浏览器 WebSocket 客户端、延迟测量与帧插值缓冲
├── src/engine/          # 无 DOM 60Hz 固定步长物理、武器、敌机/BOSS、PVE/PVP 规则与 AI
├── src/render/          # Canvas 2D 分层渲染、徽章缓存、爆炸/火花 VFX 与程序化 Web Audio
├── src/ui/              # 标题页、车库、徽章工坊、选关/选场、HUD 与输入管理
├── src/main.ts          # 路由与主循环入口
└── tests/               # Vitest 单元测试与跨模块集成测试
```

## 许可证

本项目基于 [GNU General Public License v3.0](./LICENSE) 开源。
