<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-banner-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/hero-banner-light.svg" />
  <img alt="FlowLens — Windows 本地全链路流量走向透视与实时审计工作台" src="docs/assets/hero-banner-light.svg" width="100%" />
</picture>

<br />

[![Latest Release](https://img.shields.io/github/v/release/Horikita-9-Suzune-Max-Ultrafast/flowlens?style=for-the-badge&logo=github&color=2563eb&label=Release)](https://github.com/Horikita-9-Suzune-Max-Ultrafast/flowlens/releases/latest)
[![Platform](https://img.shields.io/badge/Windows%2010%2F11-x64-0ea5e9?style=for-the-badge&logo=windows11&logoColor=white)](#快速上手)
[![Rust + Tauri v2](https://img.shields.io/badge/Rust%20%2B%20Tauri-v2-f97316?style=for-the-badge&logo=rust&logoColor=white)](#架构设计)
[![React 19](https://img.shields.io/badge/React%2019-TypeScript-06b6d4?style=for-the-badge&logo=react&logoColor=white)](#架构设计)
[![License](https://img.shields.io/badge/License-MIT-10b981?style=for-the-badge)](LICENSE)

<br />

**[下载便携版 v0.3.0](https://github.com/Horikita-9-Suzune-Max-Ultrafast/flowlens/releases/latest)** &nbsp;·&nbsp;
**[视觉画廊](#实机视觉画廊)** &nbsp;·&nbsp;
**[核心能力](#核心亮点)** &nbsp;·&nbsp;
**[方案对比](#对比传统网络监控工具)** &nbsp;·&nbsp;
**[更新日志](CHANGELOG.md)**

</div>

---

<div align="center">
  <img src="docs/assets/preview-ranking-light.png" alt="FlowLens 精工浅白主工作台" width="100%" />
  <br />
  <sub><b>精工浅白光学仪器主题 · 应用带宽占比排行、实时带宽心电图与单应用去向拆解</b></sub>
</div>

---

## 核心亮点

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>零内核驱动 · 原生 ETW 字节计量</h3>
      直接基于 Windows 原生 <code>ETW (FlowLens-NetTrace)</code>、<code>IP Helper</code>、<code>TCP EStats</code> 与零子进程 <code>dnsapi.dll</code> FFI 解析，无需安装 Npcap 或第三方 WFP 拦截驱动，安全无蓝屏风险。
    </td>
    <td width="50%" valign="top">
      <h3>一次 UAC · 永久免弹窗自动提权</h3>
      内置 Windows 最高权限计划任务编排（<code>FlowLensElevatedCollector</code>）：仅首次开启授权 <b>1 次 UAC</b>，此后开机自启与日常打开均自动静默启用原生 ETW 采集；WebView2 界面始终运行于普通用户态。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>~5 MB 级超轻后台常驻</h3>
      隐藏至系统托盘时自动销毁 WebView2 界面进程，后端自动降频并调用 <code>SetProcessWorkingSetSize</code> 释放工作集（实测后台静默 RSS 约 <b>5–7 MB</b>），点击托盘瞬时恢复界面。
    </td>
    <td width="50%" valign="top">
      <h3>3D 地球 × 2D 亚太航线双视图</h3>
      按需懒加载 Three.js 3D 交互地球与高 DPI 2D 亚太居中平面航线图，支持 6 组独立图层开关、多预设相机视角、高并发航线聚合与一键 PNG 导出。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Clash / Mihomo 代理链全透视</h3>
      双通道实时接入 <code>WS /logs</code> 与 <code>/connections</code>，精准关联直连出口、代理节点、命中规则与秒拒 <code>REJECT</code> 事件，并支持 TUN Fake-IP 归属解析。
    </td>
    <td width="50%" valign="top">
      <h3>诚实每日账本 · FTS5 审计 · 可逆防护</h3>
      SQLite WAL + FTS5 毫秒全文检索，严格按实际观测时间累加运行期真实流量、00:00 自动换日；支持 <code>CSV / JSONL / Markdown</code> 导出与可逆 Windows 防火墙出站阻断。
    </td>
  </tr>
</table>

---

## 实机视觉画廊

### 精工浅白 × 深岩墨 · 双主题自适应

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/assets/preview-ranking-light.png" alt="精工浅白主题" width="100%" />
      <br />
      <sub><b>精工浅白（Precision Light）</b> — 陶瓷白画布与高透光学层级</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/assets/preview-ranking-dark.png" alt="深岩墨主题" width="100%" />
      <br />
      <sub><b>深岩墨（Obsidian Ink）</b> — 低眩光暗色仪表盘与霓虹流带</sub>
    </td>
  </tr>
</table>

### 四大核心可视化视图

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/assets/preview-sankey.png" alt="流向河四段光流桑基图" width="100%" />
      <br />
      <sub><b>流向河（Sankey River）</b> — 应用 → 路由通道 → 语义服务 → 目标区域四段光流</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/assets/preview-globe-3d.png" alt="3D 交互全球航线地球" width="100%" />
      <br />
      <sub><b>3D 全球航线（Global Globe）</b> — 微光点阵地球、代理中转跃点与实时跨区排行</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/assets/preview-map-2d.png" alt="2D 亚太居中全球航线地图" width="100%" />
      <br />
      <sub><b>2D 全球全景航线（Global Map 2D）</b> — 亚太居中投影、完整欧亚美航线一览无余</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/assets/preview-swimlanes.png" alt="时空泳道多分类带宽心电图" width="100%" />
      <br />
      <sub><b>时空泳道（Swimlane ECG）</b> — 8 大语义分类单调三次样条实时波形泳道</sub>
    </td>
  </tr>
</table>

---

## 对比传统网络监控工具

| 能力维度 | **FlowLens v0.3.0** | Windows 资源监视器 | 传统抓包 / 商业防火墙软件 |
| :--- | :---: | :---: | :---: |
| **无需内核驱动（零蓝屏风险）** | 原生 ETW 零驱动 | 原生 | 多数依赖 Npcap / WFP 驱动 |
| **后台常驻内存占用** | **~5–7 MB**（托盘销毁 WebView2） | ~20–40 MB | ~120–400 MB |
| **开机免 UAC 自动提权** | **支持**（计划任务 1 次授权） | — | 需常驻 SYSTEM 重型服务 |
| **Clash / Mihomo 代理链与规则透视** | **原生双通道关联** | 不支持 | 不支持（仅见代理进程本身） |
| **流向桑基图 + 3D/2D 全球航线** | **内置 7 大光学视图** | 纯文字表格 | 多数仅列表或基础折线图 |
| **开源免费 · 100% 本地无遥测** | **MIT 开源 · 纯本地闭环** | 系统自带 | 多为闭源付费订阅 |

---

## 快速上手

### 1. 下载便携版（开箱即用，约 7 MB）

1. 前往 **[GitHub Releases](https://github.com/Horikita-9-Suzune-Max-Ultrafast/flowlens/releases/latest)** 下载 `FlowLens-v0.3.0-windows-x64-portable.zip`（可选核对 `SHA256SUMS.txt`）。
2. 解压至任意固定目录（如 `D:\Apps\FlowLens\`），双击运行 **`FlowLens.exe`**。
3. 点击首页顶部提示条中的 **「开启永久免 UAC 提权」**（或在 `设置中心 → 轻量与后台驻留` 中开启开关），确认这 **1 次 UAC** 后，即可立即启用原生 ETW 实时字节计量，此后开机与重启永不再弹窗。

> **快捷键速查**：按数字键 **`1`–`7`** 秒切七大工作台视图（应用排行 / 流向河 / 日志中心 / 时空泳道 / 全球航线 / 规则防护 / 设置中心）；**`Esc`** 关闭右侧流向解剖抽屉；**`Space`** 暂停或继续日志滚屏。

---

## 架构设计

```mermaid
flowchart LR
    subgraph Desktop["Tauri v2 无边框桌面壳 · 普通用户态"]
        UI["React 19 + Canvas 2D / Three.js 工作台"]
        Tray["系统托盘 · 工作集回收 · 计划任务编排"]
    end

    subgraph Task["Windows Task Scheduler · 可选"]
        SchTask["FlowLensElevatedCollector (HighestAvailable)"]
    end

    subgraph Server["flowlens-server · 127.0.0.1:17920 · Rust Axum"]
        Col["ETW + IPHelper + EStats + Win32 DNS FFI"]
        Proxy["Clash / Mihomo 双通道适配器"]
        Enrich["ProcessInspector + svchost SCM + GeoIP/ASN"]
        Core["FlowAggregator + 可逆防火墙 + 离线/Ollama 研判"]
        Store["SQLite WAL + FTS5 + 每日诚实账本"]
    end

    UI <-->|"Token + Origin 校验 HTTP / WebSocket"| Server
    Tray -.->|"1 次 UAC 注册 · 后续零弹窗 schtasks /Run"| SchTask
    SchTask -->|"开机与按需免弹窗拉起高权限后端"| Server
    Col --> Enrich
    Proxy --> Enrich
    Enrich --> Core
    Core --> Store
```

---

<details>
<summary><b>从源码构建与开发环境指南（点击展开）</b></summary>

<br />

**前置环境**：Windows 10/11 x64 · Rust 1.85+ · Node.js 20+ · pnpm 9+

```powershell
# 1. 克隆仓库
git clone https://github.com/Horikita-9-Suzune-Max-Ultrafast/flowlens.git
cd flowlens

# 2. 构建前端资源并运行测试
pnpm --dir apps/web install
pnpm --dir apps/web typecheck
pnpm --dir apps/web test
pnpm --dir apps/web build

# 3. 运行 Rust Workspace 测试并编译采集引擎
cargo test --workspace
cargo build --release -p flowlens-server

# 4. 运行桌面壳测试并编译无边框客户端
Push-Location apps/desktop
cargo test
cargo build --release
Pop-Location
```

编译产物位于 `target\release\flowlens-server.exe` 与 `apps\desktop\target\release\FlowLens.exe`，与 `rules\` 目录放入同一目录即可便携运行。

</details>

<details>
<summary><b>仓库目录结构（点击展开）</b></summary>

<br />

```text
flowlens/
├── apps/
│   ├── desktop/              # Tauri v2 无边框桌面壳、托盘驻留、开机自启与计划任务自动提权
│   └── web/                  # React 19 + TS + Tailwind v4 + GSAP + Three.js 前端工作台
├── crates/
│   ├── flowlens-proto/       # 前后端共享 camelCase 强类型协议契约
│   ├── flowlens-collectors/  # Windows 原生 ETW / IPHelper / EStats / Win32 DNS / Clash 采集器
│   ├── flowlens-enrich/      # 进程识别、svchost 服务拆解、GeoIP/ASN 与离线语义分类
│   ├── flowlens-logger/      # SQLite WAL + FTS5 审计日志与每日诚实账本
│   ├── flowlens-core/        # 四段桑基/航线聚合器、可逆系统防火墙与按需 AI 研判
│   └── flowlens-server/      # 本地 Axum HTTP/WebSocket 服务与优雅关闭控制
├── docs/assets/              # 自适应浅/深色 Hero Banner 与全视图实机预览图
├── rules/builtin/            # 4 组全离线域名/进程语义规则词典
└── scripts/                  # 本地开发与提权辅助脚本
```

</details>

<details>
<summary><b>安全、隐私与彻底卸载说明（点击展开）</b></summary>

<br />

- **100% 本地闭环**：采集服务仅绑定 `127.0.0.1:17920`，所有读写端点严格校验本机 Token 与 Origin 白名单，零云端上报、零遥测埋点。
- **最小权限隔离**：仅轻量 Rust 后端按需运行在管理员权限以订阅 ETW 会话，渲染界面（WebView2）始终保持非特权状态。
- **零残留卸载**：在设置中心关闭「开机静默启动」与「免 UAC 自动提权」，托盘退出 FlowLens，直接删除便携目录即可完全清除（防火墙规则亦可于「规则防护」页一键撤销）。

</details>

---

<div align="center">

如果 **FlowLens** 帮你看清了本机每一条流量的去向，欢迎点一颗 **Star** 支持！

Made with Rust, Tauri v2 & React 19 · Released under the [MIT License](LICENSE)

</div>
