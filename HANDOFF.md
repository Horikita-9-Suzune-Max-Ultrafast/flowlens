# FlowLens 跨会话交接文档（Handoff）

- **更新时间**：2026-12-07
- **项目目录**：`F:\antigravity-workspaces\flowlens`（独立 Git 仓库，尚未推送远端）
- **成品便携桌面包**：`F:\antigravity-workspaces\flowlens\dist\FlowLens\FlowLens.exe`（6.75 MB）+ `flowlens-server.exe`（9.76 MB）
- **桌面快捷方式**：`C:\Users\Umino Miyako\Desktop\FlowLens.lnk` → `F:\antigravity-workspaces\flowlens\dist\FlowLens\FlowLens.exe`

---

## 1. 已锁定的架构与设计基线（勿回退）

1. **核心定位**：Windows 本地全链路强可视化流量走向 + 实时审计日志工作台（全景可观测 + 代理链透视 + 轻量可逆出站阻断，不开发重型内核拦截驱动）。
2. **后端技术栈（Rust 1.99 Workspace）**：
   - `crates/flowlens-proto`：前后端共享 `camelCase` 强类型契约（含 `AppTrafficSummary`、`FlowSnapshotFrame`、`TrafficLogEntry`、`GlobeArc`、`FirewallRuleItem`、`AiExplainRequest/Response`）。
   - `crates/flowlens-collectors`：
     - `ip_helper.rs` + `tcp_estats.rs` + `etw_net.rs` + `dns_cache.rs`：Windows 原生零驱动采集（普通权限读连接快照，管理员提权启用私有 ETW `FlowLens-NetTrace` + `GetPerTcpConnectionEStats` 实时字节计量 + 本地 DNS 缓存域名映射；已过滤 `PID 0 Idle`）。
     - `proxy_clash.rs`：Clash Verge / Mihomo / Sing-box 双通道适配器（同时解析 `WS /logs` 捕获秒拒 `REJECT` 与完整命中规则，以及 `/connections` 实时字节增量）。
     - `replay_mock.rs`：全场景高拟真演示模拟器；`sni_trait.rs`：预留可选被动 SNI 嗅探接口。
   - `crates/flowlens-enrich`：进程身份与 `svchost.exe` Windows SCM 服务中文拆解、离线 GeoIP/ASN、[`rules/builtin/*.json`](rules/builtin/01-system-windows.json) 4 组离线语义词典、本地确定性异常检测。
   - `crates/flowlens-logger`：SQLite WAL + FTS5 全文检索 + 按天 JSONL 归档（`data/logs/flowlens-YYYY-MM-DD.jsonl`）+ `daily_totals` / `daily_app_totals` 今日持久累计流量账本 + `CSV (UTF-8 BOM) / JSONL / Markdown` 导出。
   - `crates/flowlens-core`：阻尼四段桑基聚合器、带系统关键进程护栏的可逆防火墙管理（`FlowLens-Block-*`）、默认关闭的按需脱敏 AI 研判（离线启发式 / 本地 Ollama）。
   - `crates/flowlens-server`：绑定 `127.0.0.1:17920` 的无黑框 Axum 服务（Release 启用 `windows_subsystem = "windows"`），带 Token + Origin/CORS 白名单（兼容 `http://tauri.localhost`），已自动剔除自身 PID 与 `127.0.0.1:17920` 自环回流量，支持 `--root / --mode / --port / --token` 启动参数。
3. **前端与视觉契约（`apps/web`，React 19 + TS + Tailwind v4 + GSAP + Three.js）**：
   - 严格遵循 `frontend-design-baseline` + `gemini-frontend-design (gfd)` + `Emil` 6 模块 + `GSAP`（`core`/`react`/`plugins-Flip`/`utils`/`performance`）。
   - 深岩墨精密控制台默认 + 一键切换精工浅色双主题；Radix 灰阶 + `oklch()` 色相偏移光带 + `1px` 顶部受光边 + `tabular-nums` + 严格 `100dvh` 四边骨架；无装饰中点、无假 LIVE 呼吸点、无卡片套卡片。
   - **6 大模块化一级视图**：
     1. `应用排行`（[`AppRankingLens.tsx`](apps/web/src/lenses/AppRankingLens.tsx)，默认首页：今日累计总流量 KPI + 实时速率 + 5 维度排序 + 双色诚实占比条 + 右侧应用去向拆解 + 一键跳日志）
     2. `流向河`（[`SankeyRiverLens.tsx`](apps/web/src/lenses/SankeyRiverLens.tsx)：四段 SVG/DOM + Canvas 2D 光学流带与实测速率粒子 + `GSAP Flip` 阻尼换位）
     3. `日志中心`（[`LogCenterLens.tsx`](apps/web/src/lenses/LogCenterLens.tsx)：5 列文字+数字排版、三色去向竖轨、`×N` 智能折叠刷屏、`Aa/ab/.*` 正则过滤、`Space` 瞬时暂停、实时/历史全库切换与多格式导出）
     4. `时空泳道`（[`SwimlaneEcgLens.tsx`](apps/web/src/lenses/SwimlaneEcgLens.tsx)）
     5. `全球航线`（[`GlobalGlobeLens.tsx`](apps/web/src/lenses/GlobalGlobeLens.tsx)：按需懒加载 Three.js，独立场景初始化 + 增量航线组更新，切离即释放 WebGL/GPU）
     6. `规则防护`（[`RulesAndGuardLens.tsx`](apps/web/src/lenses/RulesAndGuardLens.tsx)：Clash Verge 控制面配置 + 可逆防火墙管理 + 离线语义词典）
   - 跨视图联动：顶部可拖动回放时间轴（`TimelineScrubber`）、底部可折叠联动日志抽屉（`LiveLogDock`）、右侧吸顶解剖抽屉（`FlowInspectorDrawer`，含 **AI 四态契约**）。
4. **桌面原生壳（`apps/desktop`，Tauri v2.13）**：
   - 内嵌 `apps/web/dist` 与专属图标，启动自动静默通过 `ShellExecuteW("runas", SW_HIDE)` 提权拉起同目录 `flowlens-server.exe`（取消 UAC 则优雅降级普通用户态）；
   - 关闭窗口默认最小化到 Windows 系统托盘继续记录今日流量与日志；托盘右键支持显示主窗口、提权重启采集引擎、彻底退出（同时结束采集进程）。

---

## 2. 当前已验证状态

| 检查项 | 命令 | 状态 |
| :--- | :--- | :--- |
| Rust 后端单测 | `cargo test --workspace` | 5/5 通过，0 警告 |
| 前端类型检查 + 单测 + 构建 | `pnpm --dir apps/web typecheck && pnpm --dir apps/web test && pnpm --dir apps/web build` | 0 错误，2/2 通过 |
| 桌面端 & 无黑框后端编译 | `apps/desktop` (`cargo build --release`) + `flowlens-server` (`cargo build --release`) | 0 警告通过，已装配至 `dist\FlowLens\` |
| 双视口实机视觉验收 | `1440×900`（深/浅双主题、抽屉展开、3D 地球、应用排行、日志中心）+ `390×844` | 全部复测通过，0 JS 控制台报错 |

---

## 3. 常用开发与重打包命令

```powershell
# 1. 前端构建（修改 UI 后必跑）
Set-Location F:\antigravity-workspaces\flowlens\apps\web
pnpm typecheck; pnpm test; pnpm build

# 2. 重新编译后端（若 dist\FlowLens\flowlens-server.exe 正在运行，请先右键托盘退出 FlowLens）
Set-Location F:\antigravity-workspaces\flowlens
cargo test --workspace
cargo build --release -p flowlens-server

# 3. 重新编译 Tauri v2 桌面壳并刷新 dist\FlowLens\
Set-Location F:\antigravity-workspaces\flowlens\apps\desktop
cargo build --release
Copy-Item F:\antigravity-workspaces\flowlens\apps\desktop\target\release\FlowLens.exe F:\antigravity-workspaces\flowlens\dist\FlowLens\FlowLens.exe -Force
Copy-Item F:\antigravity-workspaces\flowlens\target\release\flowlens-server.exe F:\antigravity-workspaces\flowlens\dist\FlowLens\flowlens-server.exe -Force
```

---

## 4. 下一会话可选迭代清单（按优先级）

1. **Clash Verge Named Pipe 自动零配置发现**：当前 `proxy_clash.rs` 自动探测 `127.0.0.1:9097/9090/9091` 或由用户在「规则防护」手填地址与 Secret；后续可补 Windows Named Pipe（`\\.\pipe\verge-mihomo`）支持，实现 Clash Verge Rev 零配置开箱即连。
2. **原生 DNS-Client ETW 实时事件流 & IPv6 计量**：在 `etw_net.rs` 补充 IPv6（Opcode 26/27）与 `Microsoft-Windows-DNS-Client` ETW 订阅，替代定时轮询 `Get-DnsClientCache`，做到毫秒级直连域名捕获。
3. **系统托盘增强与开机自启开关**：在 Tauri 壳内新增「开机静默启动到托盘」开关、托盘悬浮 Tooltip 实时显示当前上下行速率与今日累计流量。
4. **应用真实原生 EXE 图标提取**：后端从 Windows EXE 资源提取真实 PNG 图标缓存至内存并下发，替代当前 `AppIcon.tsx` 矢量分类图标。
5. **代码首次提交（Git Commit）**：当前仓库已初始化 `.git` 与 `.gitignore`，尚未执行首次 `git commit`，确认体验满意后可统一提交基线。
