# FlowLens

Windows 本地全链路强可视化流量走向与实时审计日志工作台。

## 核心架构

- `crates/flowlens-proto`：前后端共享强类型协议（流向图快照、5 类结构化日志事件、代理规则、处置动作、AI 研判契约）
- `crates/flowlens-collectors`：Windows 原生 IP Helper / ETW 采集器、Clash Verge / Mihomo 双通道（`WS /logs` + `WS /connections`）适配器、可插拔 SNI Trait 与高拟真回放模拟器
- `crates/flowlens-enrich`：进程身份与 `svchost` 服务拆解、代理链路拼接、全离线语义指纹库与启发式异常检测
- `crates/flowlens-logger`：SQLite WAL + FTS5 全文毫秒检索 + 按天 JSONL 轮转归档 + CSV / JSONL / Markdown 导出
- `crates/flowlens-core`：250ms 阻尼四段桑基聚合器、可逆系统防火墙规则管理（`FlowLens-Block-*`）与按需脱敏 AI 研判
- `crates/flowlens-server`：绑定 `127.0.0.1` 的随机 Token + Origin 校验 Axum HTTP/WebSocket 本地服务
- `apps/web`：React 19 + TypeScript + Tailwind CSS v4 + GSAP + 按需懒加载 Three.js 强可视化工作台

## 快速启动

```powershell
# 开发模式（普通权限即可体验真实连接 + 代理联动 + 高拟真演示）
.\scripts\dev.ps1

# 提权采集模式（仅 Rust 后端提权启用完整 ETW，前端仍在普通用户权限运行）
.\scripts\run-elevated.ps1
```
