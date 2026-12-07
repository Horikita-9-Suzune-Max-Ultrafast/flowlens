# FlowLens 跨会话交接文档（Handoff）

- **更新时间**：2026-12-07（v0.2 Precision Light · Ultra-Lightweight · Smooth Motion）
- **项目目录**：`F:\antigravity-workspaces\flowlens`（独立 Git 仓库，已打安全回滚基线标签 `v0.1.0-baseline` @ `6d3e74a`，尚未推送远端）
- **成品便携桌面包**：`F:\antigravity-workspaces\flowlens\dist\FlowLens\FlowLens.exe`（7.07 MB）+ `flowlens-server.exe`（10.01 MB）
- **桌面快捷方式**：`C:\Users\Umino Miyako\Desktop\FlowLens.lnk` → `F:\antigravity-workspaces\flowlens\dist\FlowLens\FlowLens.exe`

---

## 1. 已锁定的架构与设计基线（v0.2，勿回退）

1. **核心定位**：Windows 本地全链路强可视化流量走向 + 实时审计日志工作台（全景可观测 + 代理链透视 + 轻量可逆出站阻断，不开发重型内核拦截驱动）。
2. **后端技术栈（Rust 1.99 Workspace）**：
   - `crates/flowlens-proto`：前后端共享 `camelCase` 强类型契约（含 `AppSettings`、`RuntimeMetrics`、`ResetTodayResponse`、`MaintenanceResponse`、`AppTrafficSummary`、`FlowSnapshotFrame`、`TrafficLogEntry`、`GlobeArc`、`FirewallRuleItem`、`AiExplainRequest/Response`）。
   - `crates/flowlens-collectors`：
     - `ip_helper.rs` + `tcp_estats.rs` + `etw_net.rs` + `dns_cache.rs`：Windows 原生零驱动采集（普通权限读连接快照，管理员提权启用私有 ETW `FlowLens-NetTrace` + `GetPerTcpConnectionEStats` 实时字节计量；`dns_cache.rs` 已彻底移除 `powershell.exe` 子进程轮询，改为零子进程 Win32 `dnsapi.dll` FFI `DnsGetCacheDataTable` + `DnsQuery_W (DNS_QUERY_NO_WIRE_QUERY)`；`etw_net.rs` 采用平滑 epoch 淘汰，不再硬清空）。
     - `proxy_clash.rs`：Clash Verge / Mihomo / Sing-box 双通道适配器（同时解析 `WS /logs` 捕获秒拒 `REJECT` 与完整命中规则，以及 `/connections` 实时字节增量，随前后台自动调频）。
     - `replay_mock.rs`：全场景高拟真演示模拟器；`sni_trait.rs`：预留可选被动 SNI 嗅探接口。
   - `crates/flowlens-enrich`：按需刷新 `ProcessInspector::refresh_for_pids`（仅即时查未知 PID，每 30s 全表扫描、90s 刷 SCM `svchost.exe` 中文拆解）；离线 GeoIP/ASN；[`rules/builtin/*.json`](rules/builtin/01-system-windows.json) 4 组离线语义词典；`anomaly_engine.rs` 收紧为仅真实高危（持续高上行外发 / 可疑未签名进程非常规端口）触发 `High`，消除日常未签名应用误报导致的红条码闪烁。
   - `crates/flowlens-logger`：SQLite WAL + FTS5 全文检索 + 可选按天 JSONL 归档（默认关闭降磁盘写入）+ 自动迁移 `daily_totals`（含 `recorded_secs`、`recording_since_ms`）/ `daily_app_totals` 今日诚实运行期账本 + `reset_today_totals`（保留历史日期）+ `compact_and_prune`（过期/50,000 行裁剪 + WAL `TRUNCATE` + `VACUUM`）+ `CSV (UTF-8 BOM) / JSONL / Markdown` 导出。
   - `crates/flowlens-core`：阻尼四段桑基聚合器、带系统关键进程护栏的可逆防火墙管理（`FlowLens-Block-*`）、默认关闭的按需脱敏 AI 研判（离线启发式 / 本地 Ollama）。
   - `crates/flowlens-server`：绑定 `127.0.0.1:17920` 的无黑框 Axum 服务（Release 启用 `windows_subsystem = "windows"`），带 Token + Origin/CORS 白名单（兼容 `http://tauri.localhost`）：
     - **诚实每日账本（`DailyLedger`）**：按真实 `Instant` 耗时 `dt_secs` 累加运行/后台驻留期间观测字节增量，移除历史 socket `max()` 泄漏，午夜 00:00 自动换日归零，并将今日空闲应用合并进累计排行（Top 40）。
     - **超轻自适应后台态**：无 WS 界面订阅时自动降频至 `backgroundIntervalMs`（默认 2000ms），跳过桑基/地球/排行/JSON 序列化，15s 批量落库并调用 `SetProcessWorkingSetSize` 释放工作集；UI 重连由 `Notify` 瞬时唤醒。
     - **新增管理接口**：`GET/POST /api/v1/settings`（持久化至 `data/settings.json`）、`GET /api/v1/stats/runtime`（含 `K32GetProcessMemoryInfo` 实测 RSS MB）、`POST /api/v1/totals/reset`、`POST /api/v1/logs/maintenance`。
3. **前端与视觉契约（`apps/web`，React 19 + TS + Tailwind v4 + GSAP + Three.js）**：
   - 严格遵循 `frontend-design-baseline` + `gemini-frontend-design (gfd)` + `Emil` 动效规范 + `GSAP`；默认 **精工浅白光学仪器主题**（`#F7F8FA` 陶瓷灰画布 + `#FFFFFF` 纯白面板 + 首屏防闪烁内联脚本 + 零阻塞远程字体 + 保留深岩墨 / 跟随系统切换），零 `transition: all`、零装饰性中点 `·`、零假 LIVE 呼吸点。
   - **丝滑 Canvas 2D 光学波形与动效**：
     - `utils/ecgMath.ts`：Fritsch-Carlson 单调三次样条（零下冲过冲）+ 快攻慢放阻尼峰值（180ms 攻 / 2.2s 放）+ 三档平滑滤波 + 异常点间距折叠（≥18px，彻底消灭红条码）。
     - `TimelineScrubber.tsx`（高 DPI Canvas 2D 实时心电）、`SwimlaneEcgLens.tsx`（稳定语义行序 + 单调样条泳道）、`SankeyRiverLens.tsx`（持久化 `useRef` 单一 rAF 循环修复 500ms 粒子重置、流带宽度 lerp 平滑、白底高透光粒子）；全部支持 `document.hidden` 自动停帧与「极简静默」/ `prefers-reduced-motion` 0 rAF。
     - `createStreamSocket` 具备可见性感知：窗口隐藏或最小化到托盘时自动断开 WS，使后端立即切入超轻后台态。
   - **7 大模块化视图（支持快捷键 `1`–`7`、`Esc`、`Space`）**：
     1. `应用排行`（[`AppRankingLens.tsx`](apps/web/src/lenses/AppRankingLens.tsx)，默认首页：今日已记录总流量 + 已运行记录时长 + 5 维度排序 + 双单位 `MB/s` / `Mbps` + 今日空闲应用保留）
     2. `流向河`（[`SankeyRiverLens.tsx`](apps/web/src/lenses/SankeyRiverLens.tsx)）
     3. `日志中心`（[`LogCenterLens.tsx`](apps/web/src/lenses/LogCenterLens.tsx)）
     4. `时空泳道`（[`SwimlaneEcgLens.tsx`](apps/web/src/lenses/SwimlaneEcgLens.tsx)）
     5. `全球航线`（[`GlobalGlobeLens.tsx`](apps/web/src/lenses/GlobalGlobeLens.tsx)，按需懒加载 Three.js，隐藏自动停帧、切离释放 WebGL）
     6. `规则防护`（[`RulesAndGuardLens.tsx`](apps/web/src/lenses/RulesAndGuardLens.tsx)）
     7. `设置中心`（[`SettingsLens.tsx`](apps/web/src/lenses/SettingsLens.tsx)，底置独立入口：实时引擎 RSS/模式/库体积自检仪表、主题/单位/动效/心电平滑、采样频率与托盘省内存策略、开机静默自启、今日重置与数据库压缩维护）
4. **桌面原生壳（`apps/desktop`，Tauri v2.0 + v0.2.0）**：
   - 启动窗口背景 `#F7F8FA` 零闪黑，内嵌全新 **v0.2 精工陶瓷白光学棱镜双流向图标**（`apps/desktop/icons/{icon.png,icon.ico}`、`assets/flowlens.ico`、`apps/web/public/favicon.png`，16–256px 多分辨率透明圆角无白角）。
   - 支持 `--minimized` 开机静默入托盘启动（免 UAC 弹窗打扰）、两级托盘策略（默认「托盘极致省内存模式」关闭窗口即销毁 WebView2 进程并回收工作集，点托盘瞬时重建窗口）、HKCU `Run` 开机自启 IPC（`get_desktop_status` / `apply_desktop_prefs`）、零额外依赖原始 `TcpStream` 4s 实时托盘 Tooltip（显示今日已记录流量与实时上下行速率）。

---

## 2. v0.2 实测验证与轻量对比

| 检查项 | 命令 / 实测场景 | 结果 |
| :--- | :--- | :--- |
| Rust 后端单测 | `cargo test --workspace` | **14/14 通过**，0 警告 |
| Tauri 桌面壳单测 | `cargo test` (`apps/desktop`) | **4/4 通过**，0 警告 |
| 前端类型检查 + 单测 + 构建 | `pnpm --dir apps/web typecheck && test && build` | **0 错误，11/11 通过**（`format.test.ts` 4 + `ecgMath.test.ts` 7） |
| Release 编译与打包 | `flowlens-server`（10.01 MB）+ `FlowLens.exe`（7.07 MB） | **0 警告**，已装配至 `dist\FlowLens\` |
| `flowlens-server.exe` 内存对比 | v0.1 实机常驻 **43.0 MB** → v0.2 实测 | 活跃前台 **11.20 MB**（-74%）；无 UI 后台静默 **4.75–6.43 MB**（-85%～-89%） |
| SQLite 维护压缩实测 | `POST /api/v1/logs/maintenance`（WAL `TRUNCATE` + `VACUUM`） | 45.73 MB → 40.82 MB（单次立省 4.91 MB） |
| 双视口实机视觉验收 | `1440×900`（默认浅白排行+心电、设置、泳道、流向河、深色排行）+ `390×844` 窄屏 | **6/6 截图逐张目检通过**，0 JS 控制台报错、0 红条码闪烁、0 横向溢出、7/7 移动端底栏按钮完整呈现 |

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
cargo test
cargo build --release
Copy-Item F:\antigravity-workspaces\flowlens\apps\desktop\target\release\FlowLens.exe F:\antigravity-workspaces\flowlens\dist\FlowLens\FlowLens.exe -Force
Copy-Item F:\antigravity-workspaces\flowlens\target\release\flowlens-server.exe F:\antigravity-workspaces\flowlens\dist\FlowLens\flowlens-server.exe -Force
```

---

## 4. 下一会话可选迭代清单（按优先级）

1. **Clash Verge Named Pipe 自动零配置发现**：在 `proxy_clash.rs` 补充 Windows Named Pipe（`\\.\pipe\verge-mihomo`）支持，实现 Clash Verge Rev 零配置开箱即连。
2. **原生 DNS-Client ETW 实时事件流 & IPv6 计量**：在 `etw_net.rs` 补充 IPv6（Opcode 26/27）与 `Microsoft-Windows-DNS-Client` ETW 订阅，实现毫秒级直连域名与 IPv6 计量。
3. **应用真实原生 EXE 图标提取**：后端从 Windows EXE 资源提取真实 PNG 图标缓存至内存并下发，替代 `AppIcon.tsx` 矢量分类图标。
4. **远端推送（可选）**：确认 v0.2 提交满意后可绑定远端 Git 仓库推送备份；如需回滚随时 `git checkout v0.1.0-baseline`。
