<div align="center">

<img src="apps/web/public/favicon.png" alt="FlowLens Logo" width="84" height="84" />

# FlowLens

**Windows 本地全链路流量走向透视与实时审计工作台**

*Zero-Driver Native ETW · Ultra-Lightweight ~5 MB Background · Precision Optical UI*

[![Release](https://img.shields.io/github/v/release/Horikita-9-Suzune-Max-Ultrafast/flowlens?style=flat-square&color=2563eb)](https://github.com/Horikita-9-Suzune-Max-Ultrafast/flowlens/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0ea5e9?style=flat-square)](#快速使用)
[![Backend](https://img.shields.io/badge/backend-Rust%20%2B%20Tauri%20v2-f97316?style=flat-square)](#系统架构)
[![Frontend](https://img.shields.io/badge/frontend-React%2019%20%2B%20TypeScript-06b6d4?style=flat-square)](#系统架构)
[![License](https://img.shields.io/badge/license-MIT-10b981?style=flat-square)](LICENSE)

[下载最新版](https://github.com/Horikita-9-Suzune-Max-Ultrafast/flowlens/releases/latest) · [更新日志](CHANGELOG.md) · [核心功能](#核心特性) · [从源码构建](#从源码构建)

</div>

---

## 为什么选择 FlowLens？

FlowLens 是一款专为 Windows 打造的**零内核驱动、超低资源占用、纯本地闭环**网络可观测与流量审计桌面工作台。它把传统枯燥的连接列表升级为直观的光学仪器级视图：每个进程连向哪里、走了直连还是代理节点、被哪条规则命中或拦截、今天跑了多少流量，一目了然。

### 核心特性

| 维度 | 实现细节 |
| :--- | :--- |
| **零驱动原生采集** | 基于 Windows 原生 ETW (`FlowLens-NetTrace`)、IP Helper、TCP EStats 与零子进程 Win32 `dnsapi.dll` FFI 缓存查询，无需安装 Npcap 或第三方内核驱动。 |
| **永久免 UAC 自动提权** | 支持通过 Windows 任务计划程序（`FlowLensElevatedCollector`，`HighestAvailable`）一键配置——仅首次授权 1 次 UAC，此后开机自启与日常打开均自动静默启用原生 ETW 字节计量，桌面 UI 保持普通用户权限运行。 |
| **超轻后台常驻** | 窗口隐藏至托盘时可自动销毁 WebView2 界面进程，后端自动降频并调用 `SetProcessWorkingSetSize` 回收工作集（实测后台静默内存约 **5–7 MB**），点击托盘瞬时恢复界面。 |
| **3D / 2D 全球航线** | 按需懒加载 Three.js 3D 地球与高 DPI 2D 亚太居中投影地图双视图切换，支持海岸线/点阵/经纬网/流动光粒图层开关、预设视角、策略筛选与 PNG 导出。 |
| **代理链深度透视** | 原生适配 Clash Verge / Mihomo / Sing-box 双通道（`WS /logs` + `/connections`），关联直连/代理出口节点、命中规则与秒拒 `REJECT` 事件，支持 TUN Fake-IP 归属解析。 |
| **诚实每日账本与审计** | 基于 SQLite WAL + FTS5 全文检索，严格按实际观测时间累加运行期真实字节增量、00:00 自动换日；支持 `CSV / JSONL / Markdown` 导出、可逆系统防火墙出站阻断与按需脱敏 AI 研判。 |

---

## 7 大工作台视图

按键盘数字键 `1`–`7` 即可毫秒切换视图，`Esc` 关闭右侧流向解剖抽屉，`Space` 暂停/恢复日志滚屏：

| 快捷键 | 视图 | 说明 |
| :---: | :--- | :--- |
| `1` | **应用排行** | 今日已记录总流量、实时上下行速率、5 维度排行与单应用去向拆解，离线应用自动保留于今日账本。 |
| `2` | **流向河（Sankey）** | 四段阻尼光流桑基图：`应用 → 路由通道 → 语义服务 → 目标区域`，实时呈现流量汇聚与分叉。 |
| `3` | **日志中心** | SQLite FTS5 全文毫秒检索，按进程/策略/事件类型/风险等级筛选，支持一键导出审计报表。 |
| `4` | **时空泳道** | 多应用单调三次样条带宽心电图泳道，配合顶部可回溯时间轴定位瞬时峰值。 |
| `5` | **全球航线** | 3D 交互地球与 2D 航线地图双视图，聚合高并发并发流，直观追踪直连与代理跃点路径。 |
| `6` | **规则防护** | 离线语义指纹规则库、代理适配器配置，以及带系统关键进程护栏的可逆 Windows 防火墙阻断管理。 |
| `7` | **设置中心** | 实时后端 RSS 与库体积仪表、精工浅白/深岩墨主题、采样周期、托盘省内存、开机自启与免 UAC 自动提权开关。 |

---

## 系统架构

```mermaid
flowchart LR
    subgraph Desktop["Tauri v2 无边框桌面壳 (普通用户态)"]
        UI["React 19 + Canvas 2D / Three.js 工作台"]
        Tray["系统托盘 · 工作集回收 · 计划任务编排"]
    end

    subgraph Task["Windows Task Scheduler (可选)"]
        SchTask["FlowLensElevatedCollector (HighestAvailable)"]
    end

    subgraph Server["flowlens-server (127.0.0.1:17920 · Rust Axum)"]
        Col["ETW + IPHelper + EStats + Win32 DNS FFI"]
        Proxy["Clash / Mihomo 双通道适配器"]
        Enrich["ProcessInspector + svchost SCM + GeoIP/ASN + 离线语义规则"]
        Core["FlowAggregator + 可逆防火墙 + 离线/Ollama 研判"]
        Store["SQLite WAL + FTS5 + 每日账本"]
    end

    UI <-->|"Token + Origin 校验 HTTP / WebSocket"| Server
    Tray -.->|"首次 UAC 注册 / 后续零弹窗 schtasks /Run"| SchTask
    SchTask -->|"开机登录与按需免弹窗拉起"| Server
    Col --> Enrich
    Proxy --> Enrich
    Enrich --> Core
    Core --> Store
```

---

## 快速使用

### 方式一：下载便携版（推荐）

1. 前往 [GitHub Releases](https://github.com/Horikita-9-Suzune-Max-Ultrafast/flowlens/releases/latest) 下载 `FlowLens-v0.3.0-windows-x64.zip`（建议核对 `SHA256SUMS.txt`）。
2. 解压至任意固定目录（如 `D:\Apps\FlowLens\`），双击运行 `FlowLens.exe`。
3. 如需开启实时字节速率采集并永久免去 UAC 弹窗：
   - 点击首页提示条中的 **「开启永久免 UAC 提权」**，或进入 **设置中心 → 轻量与后台驻留 → 免 UAC 自动提权（Windows 计划任务）**；
   - 确认这 **1 次** Windows UAC 授权后，即可立即启用原生 ETW 字节计量，此后开机与日常启动均自动静默提权。

### 方式二：从源码构建

**环境要求**：Windows 10/11 x64、Rust（1.85+）、Node.js（20+）与 pnpm（9+）。

```powershell
# 1. 克隆仓库
git clone https://github.com/Horikita-9-Suzune-Max-Ultrafast/flowlens.git
cd flowlens

# 2. 安装前端依赖并构建 Web 资源
pnpm --dir apps/web install
pnpm --dir apps/web typecheck
pnpm --dir apps/web test
pnpm --dir apps/web build

# 3. 测试并编译 Rust 采集服务
cargo test --workspace
cargo build --release -p flowlens-server

# 4. 测试并编译 Tauri v2 桌面壳
Push-Location apps/desktop
cargo test
cargo build --release
Pop-Location
```

编译产物位于：
- `target\release\flowlens-server.exe`
- `apps\desktop\target\release\FlowLens.exe`

将上述两个可执行文件连同 `rules\` 目录放入同一文件夹即可独立便携运行。

---

## 仓库目录结构

```text
flowlens/
├── apps/
│   ├── desktop/              # Tauri v2 无边框桌面壳、托盘驻留、开机自启与计划任务自动提权
│   └── web/                  # React 19 + TS + Tailwind v4 + GSAP + Three.js 前端工作台
├── crates/
│   ├── flowlens-proto/       # 前后端共享 camelCase 强类型契约
│   ├── flowlens-collectors/  # Windows 原生 ETW / IPHelper / EStats / Win32 DNS / Clash 采集器
│   ├── flowlens-enrich/      # 进程识别、svchost 服务拆解、GeoIP/ASN 与离线语义分类
│   ├── flowlens-logger/      # SQLite WAL + FTS5 审计日志存储与每日账本
│   ├── flowlens-core/        # 四段桑基/航线聚合器、可逆防火墙与按需 AI 研判
│   └── flowlens-server/      # 本地 Axum HTTP/WebSocket 服务与优雅关闭控制
├── rules/builtin/            # 4 组全离线域名/进程语义规则词典
└── scripts/                  # 本地开发与提权辅助脚本
```

---

## 安全与隐私设计

- **100% 本地闭环**：服务仅监听 `127.0.0.1:17920`，所有接口均校验本机 Token 与白名单 Origin，零云端数据上传、零遥测埋点。
- **最小权限分离**：仅轻量 Rust 采集后端 `flowlens-server.exe` 按需提权以订阅 ETW 会话，包含 WebView2 的前端界面始终运行在普通用户权限下。
- **可逆与透明**：计划任务（`FlowLensElevatedCollector`）、开机启动项与防火墙规则（`FlowLens-Block-*`）均可在应用内一键查看与彻底移除。

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
