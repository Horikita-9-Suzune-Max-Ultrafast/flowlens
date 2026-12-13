# Changelog

All notable changes to **FlowLens** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.0] - 2026-12-13

### Changed
- **四段式流向河（`SankeyRiverLens`）光学仪表盘全面重构**：
  - 反转列宽与河道比例（`--sankey-col-w: clamp(178px, 17.8vw, 234px)`），释放 3 条 `120–160px` 宽阔丝带河道，彻底消除窄缝垂直线团；稀疏列自动垂直均匀分布（`space-evenly`）拉平跨列连线斜率。
  - 新增纯几何布局与命中引擎 `apps/web/src/utils/sankeyLayout.ts`（含单元测试 `sankeyLayout.test.ts`）：按对端节点 Y 坐标排序出/入端口并分配互不重叠端口区间，绘制闭环填充贝塞尔丝带与 `0.75–1.2px` 光学边界高光。
  - 以沿贝塞尔一阶导数切线对齐、首尾柔和渐隐的纤细光纤光彗取代粗描边圆点；新增严格有向端到端悬停路径追踪（仅单向上下游扩散）与画布丝带直接悬停/点击 Tooltip。
  - 升级光学微点阵底板（`--bg-stage`）、四列语义图标微盒、卡片底缘 `2px` 流量占比丝带、顶部吸顶 4 阶段表头栏与「隐藏零速」一键开关，并修复深色模式中性 `color-mix` 偏色问题。
- **全局壳体与视觉一致性精修**：
  - 左侧导航激活项新增 `2.5px` 钴蓝精密指示条；`TopBar` 遥测读数组加入竖向分割线；`AppRankingLens` 统一采用语义圆角图标微盒。
  - `LiveLogDock` 去除长破折号并支持单行实时预览点击直达右侧流量解剖抽屉；同步刷新 `docs/assets/` 实机视觉画廊截图。

### Fixed
- **后端进程重名消歧与随机本机 IPC 端口降噪**：
  - `proc_inspector.rs` 区分 `Antigravity.exe`（`Antigravity IDE`）与 `language_server.exe`（`Antigravity 语言服务`），区分 `msedge.exe` 与 `msedgewebview2.exe`（`Edge WebView2`）。
  - `flow_graph.rs` 在桑基服务列将随机高位本机环回 IPC 端口归并为单一「本机环回与 IPC」（保留日志中心与详情抽屉中的完整原始端口），并补充单元测试。

## [0.3.0] - 2026-12-10

### Added
- **免 UAC 自动提权（Windows 计划任务方案）**：
  - 桌面壳新增 `set_auto_elevate_task` IPC，支持通过 1 次 UAC 授权注册最高权限计划任务 `FlowLensElevatedCollector`（UTF-16LE XML、`HighestAvailable`、`LogonTrigger`、电池模式不中断、无 72 小时超时限制、绑定当前用户 SID 且仅向交互式用户开放只读与执行权限 `FRFX`）。
  - 注册后开机静默自启（`--minimized`）与日常启动均可零 UAC 弹窗自动拉起高权限原生 ETW 采集引擎。
  - 新增便携目录路径漂移检测与设置页「重新校准」能力；首页未提权横幅新增「开启永久免 UAC 提权」一键入口。
- **后端优雅关闭接口（`POST /api/v1/shutdown`）**：
  - 受本机 Token 与 Origin 白名单校验，退出或重启前自动将当日流量账本刷盘至 SQLite，彻底解决普通权限桌面壳无法通过 `taskkill` 结束高权限采集后端的问题。
- **一体化无边框桌面窗口（Frameless Shell）**：
  - 启用 `decorations: false` + 原生窗口拖拽区域与自绘最小化 / 最大化 / 关闭控件，视觉与顶部光学工具栏深度融合。
- **全球航线 3D / 2D 双视图全面升级**：
  - 新增高 DPI 2D 亚太居中投影航线图（`GlobalMap2D.tsx`）与内置世界陆地矢量轮廓库（`worldLand.ts` + 单元测试），支持 3D 地球 / 2D 地图即时切换。
  - 新增海岸线、陆地微粒点阵、30° 经纬网、流动光粒、城市标签与大气光晕独立图层开关、多预设相机视角与 PNG 快照导出。
  - 后端 `FlowAggregator` 扩展至最多 36 条并发聚合航线，按高风险与实时速率优先排序；`geo_asn` 增强 Clash TUN Fake-IP 识别与枢纽地理分发。
- **开源仓库与发版文档完善**：
  - 补齐 MIT `LICENSE`、新版精装 `README.md` 与规范 `CHANGELOG.md`，统一 Rust Workspace、Tauri 桌面壳与 Web 前端版本号至 `0.3.0`。

### Fixed
- **修复离线账本进程误映射为 `Idle` 与排行榜重复行问题**：
  - 修复 `ProcessInspector::inspect(0, Some(key))` 在 Windows 上误命中 PID `0`（`System Idle Process`）导致今日已关闭应用全部被覆写为 `Idle` 的根因缺陷；新增 `inspect_by_name()` 专供离线账本元数据合成，并补充回归单元测试。
  - 统一系统进程名大小写为 `System`，消除 `byApp` JSON 中 `System` / `system` 大小写重键问题。
  - 排行榜前端增加同名进程防御性去重聚合，防止异常数据触发 React 重复 `key` 渲染错位。

## [0.2.0] - 2026-12-07

### Added
- **精工浅白光学仪器主题**：默认 `#F7F8FA` / `#FFFFFF` 浅色外观（支持深岩墨与跟随系统切换），首屏零闪白/闪黑，全新陶瓷白光学棱镜双流向图标。
- **丝滑 Canvas 2D 光学波形**：引入 Fritsch-Carlson 单调三次样条、快攻慢放阻尼峰值与三档平滑滤波；支持「极简静默」与 `prefers-reduced-motion`。
- **工作台设置中心与诚实每日账本**：支持实时 RSS/库体积自检、采样间隔调节、托盘极致省内存（隐藏即销毁 WebView2）、HKCU 开机静默自启、今日流量清零与 SQLite WAL `TRUNCATE` + `VACUUM` 维护。
- **零子进程 Win32 DNS 缓存解析**：移除 `powershell.exe` 轮询，改用原生 `dnsapi.dll` FFI，后台静默内存由 ~43 MB 降至 ~5–7 MB。

## [0.1.0-baseline] - 2026-12-07

### Added
- 初始可运行基线版本：Windows 原生 IP Helper / ETW 采集、Clash Verge / Mihomo 代理联动、四段桑基流向图、SQLite FTS5 审计日志中心、可逆出站防火墙与按需脱敏 AI 研判。
