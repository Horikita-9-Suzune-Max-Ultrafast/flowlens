import { AlertTriangle, ShieldBan, Sparkles, X } from "lucide-react";
import { useEffect, useState } from "react";
import { blockProcess, explainFlowWithAi } from "../api/client";
import type { AiExplainResponse, RateUnit, TrafficLogEntry } from "../types/flowlens";
import {
  categoryLabel,
  formatBytes,
  formatClock,
  formatDuration,
  formatRate,
  policyLabel,
  riskLabel,
} from "../utils/format";

interface FlowInspectorDrawerProps {
  entry: TrafficLogEntry | null;
  rateUnit?: RateUnit;
  onClose: () => void;
  onFirewallUpdated: () => void;
}

type AiState = "idle" | "listening" | "processing" | "ready";

export function FlowInspectorDrawer({
  entry,
  rateUnit = "bytes",
  onClose,
  onFirewallUpdated,
}: FlowInspectorDrawerProps) {
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [blockMessage, setBlockMessage] = useState<string | null>(null);
  const [blocking, setBlocking] = useState(false);

  const [aiState, setAiState] = useState<AiState>("idle");
  const [aiProvider, setAiProvider] = useState<"offline-heuristic" | "ollama">("offline-heuristic");
  const [aiResult, setAiResult] = useState<AiExplainResponse | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  useEffect(() => {
    setConfirmBlock(false);
    setBlockMessage(null);
    setAiState("idle");
    setAiResult(null);
    setAiError(null);
  }, [entry?.id]);

  if (!entry) return null;

  const pol = policyLabel(entry.policyAction, entry.proxyNode);

  const handleConfirmBlock = async () => {
    setBlocking(true);
    setBlockMessage(null);
    try {
      const rule = await blockProcess(
        entry.process.name,
        entry.process.exePath || "",
        `从 FlowLens 解剖抽屉阻断 ${entry.process.name} 访问 ${entry.remoteHost}`
      );
      setBlockMessage(`已创建可逆规则 ${rule.ruleName}，可随时在「规则防护」中一键恢复。`);
      setConfirmBlock(false);
      onFirewallUpdated();
    } catch (err) {
      setBlockMessage(err instanceof Error ? err.message : "阻断失败");
    } finally {
      setBlocking(false);
    }
  };

  const handleAiExplain = async () => {
    setAiError(null);
    setAiState("listening");
    await new Promise((r) => setTimeout(r, 120));
    setAiState("processing");
    try {
      const res = await explainFlowWithAi(entry.id, aiProvider);
      setAiResult(res);
      setAiState("ready");
    } catch (err) {
      setAiError(err instanceof Error ? err.message : "研判请求失败");
      setAiState("idle");
    }
  };

  return (
    <aside className="fl-drawer-slot fl-drawer-enter" aria-label="右侧流量解剖抽屉">
      <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>
        {/* Sticky Header so Close button stays reachable even after scrolling drawer */}
        <div
          style={{
            position: "sticky",
            top: 0,
            zIndex: 5,
            margin: "-16px -16px 0",
            padding: "14px 16px 12px",
            background: "var(--bg-surface)",
            borderBottom: "1px solid var(--border-subtle)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>流量详情</h2>
          <button
            type="button"
            className="fl-btn"
            style={{ width: 28, height: 28, padding: 0 }}
            onClick={onClose}
            title="关闭详情抽屉 (Esc)"
            aria-label="关闭详情抽屉"
          >
            <X size={15} />
          </button>
        </div>

        {/* One-line Human Summary */}
        <div
          style={{
            padding: 12,
            borderRadius: "var(--radius-inner)",
            background: "var(--bg-elevated)",
            border: "1px solid var(--border-subtle)",
            borderLeft: `3px solid ${pol.colorVar}`,
          }}
        >
          <div style={{ fontSize: 13.5, fontWeight: 600, lineHeight: 1.5 }}>
            {entry.humanSummary}
          </div>
          <div style={{ marginTop: 6, fontSize: 12, color: "var(--text-secondary)" }}>
            意图分类 {categoryLabel(entry.category)}，当前判定 {riskLabel(entry.riskLevel)}
          </div>
        </div>

        {/* Risk Warning Block when Medium/High */}
        {entry.riskReasons.length > 0 && (
          <div
            style={{
              padding: 10,
              borderRadius: "var(--radius-inner)",
              background: "var(--accent-reject-soft)",
              border: "1px solid color-mix(in oklch, var(--flow-reject) 35%, transparent)",
              display: "flex",
              flexDirection: "column",
              gap: 4,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                fontSize: 12.5,
                fontWeight: 600,
                color: "var(--flow-reject)",
              }}
            >
              <AlertTriangle size={14} />
              风险提示
            </div>
            {entry.riskReasons.map((r, i) => (
              <div key={i} style={{ fontSize: 12, color: "var(--text-primary)" }}>
                {r}
              </div>
            ))}
          </div>
        )}

        {/* 4-Step End-to-End Hop Chain */}
        <div
          style={{
            padding: 12,
            borderRadius: "var(--radius-inner)",
            background: "var(--bg-input)",
            border: "1px solid var(--border-subtle)",
            display: "flex",
            flexDirection: "column",
            gap: 6,
            fontSize: 12.5,
          }}
        >
          <div style={{ color: "var(--text-muted)", fontSize: 12, fontWeight: 600 }}>端到端路径</div>
          <div className="mono">{entry.process.name}</div>
          <div style={{ color: pol.colorVar, paddingLeft: 8 }}>
            → {entry.routeChannel}
          </div>
          <div className="mono" style={{ paddingLeft: 16, wordBreak: "break-all" }}>
            → {entry.remoteHost}:{entry.remotePort}
          </div>
          <div style={{ color: "var(--text-secondary)", paddingLeft: 24 }}>
            → {entry.geo.countryName} {entry.geo.city || ""}
          </div>
        </div>

        {/* Full Matched Rule Box */}
        {entry.matchedRule && (
          <div>
            <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 6 }}>
              完整命中规则
            </div>
            <div
              className="mono"
              style={{
                padding: "8px 10px",
                borderRadius: "var(--radius-inner)",
                background: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
                fontSize: 12,
                color: "var(--text-primary)",
                wordBreak: "break-all",
              }}
            >
              {entry.matchedRule}
            </div>
          </div>
        )}

        {/* Right-Aligned Tabular Telemetry */}
        <div
          className="tabular"
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 7,
            paddingTop: 4,
            borderTop: "1px solid var(--border-subtle)",
            fontSize: 12.5,
          }}
        >
          {[
            ["记录时间", formatClock(entry.timestampMs)],
            ["源端点", `${entry.localAddr}:${entry.localPort}`],
            ["目标 IP", entry.remoteIp || "代理域名解析"],
            ["传输协议", entry.protocol],
            ["实时下行", formatRate(entry.rxBps, rateUnit)],
            ["实时上行", formatRate(entry.txBps, rateUnit)],
            ["累计收发", `↓ ${formatBytes(entry.rxBytes)} / ↑ ${formatBytes(entry.txBytes)}`],
            ["持续耗时", formatDuration(entry.durationMs)],
            ["进程 PID", String(entry.process.pid)],
            ["数字签名", entry.process.signer || "未检测到签名"],
            ...(entry.process.parentName ? [["父进程", entry.process.parentName]] : []),
            ...(entry.process.svchostService ? [["Windows 服务", entry.process.svchostService]] : []),
            ...(entry.geo.asn ? [["网络归属", entry.geo.asn]] : []),
          ].map(([k, v]) => (
            <div
              key={k}
              style={{
                display: "flex",
                alignItems: "baseline",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              <span style={{ color: "var(--text-secondary)", flexShrink: 0 }}>{k}</span>
              <span
                className="mono"
                style={{
                  color: "var(--text-primary)",
                  textAlign: "right",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {v}
              </span>
            </div>
          ))}
        </div>

        {/* Reversible Lightweight Firewall Action (Inline confirmation — zero modal walls) */}
        <div
          style={{
            paddingTop: 10,
            borderTop: "1px solid var(--border-subtle)",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          {!confirmBlock ? (
            <button
              type="button"
              className="fl-btn fl-btn-danger"
              style={{ width: "100%" }}
              onClick={() => setConfirmBlock(true)}
            >
              <ShieldBan size={14} />
              阻止此进程出站（可逆规则）
            </button>
          ) : (
            <div
              style={{
                padding: 10,
                borderRadius: "var(--radius-inner)",
                background: "var(--accent-reject-soft)",
                border: "1px solid var(--flow-reject)",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <div style={{ fontSize: 12.5 }}>
                确认在 Windows 防火墙为 <strong className="mono">{entry.process.name}</strong> 写入{" "}
                <span className="mono">FlowLens-Block-*</span> 出站阻断规则？
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  className="fl-btn fl-btn-danger"
                  style={{ flex: 1 }}
                  disabled={blocking}
                  onClick={handleConfirmBlock}
                >
                  {blocking ? "正在写入..." : "确认阻断"}
                </button>
                <button
                  type="button"
                  className="fl-btn"
                  style={{ flex: 1 }}
                  onClick={() => setConfirmBlock(false)}
                >
                  取消
                </button>
              </div>
            </div>
          )}

          {blockMessage && (
            <div style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.5 }}>
              {blockMessage}
            </div>
          )}
        </div>

        {/* Opt-In AI 4-State Contract Panel */}
        <div className="ai-shell" data-ai-state={aiState}>
          <div className="ai-shell-inner" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 600 }}>
                <Sparkles size={14} style={{ color: "var(--flow-rx-base)" }} />
                按需流量研判
              </span>
              <select
                aria-label="研判引擎"
                value={aiProvider}
                onChange={(e) => setAiProvider(e.target.value as "offline-heuristic" | "ollama")}
                style={{
                  background: "var(--bg-input)",
                  color: "var(--text-secondary)",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: 6,
                  padding: "2px 6px",
                  fontSize: 12,
                }}
              >
                <option value="offline-heuristic">离线启发式（零外联）</option>
                <option value="ollama">本地 Ollama 模型</option>
              </select>
            </div>

            <button
              type="button"
              className="fl-btn"
              style={{ width: "100%" }}
              disabled={aiState === "processing" || aiState === "listening"}
              onClick={handleAiExplain}
            >
              {aiState === "processing" ? "正在脱敏分析..." : "点击研判此条流量"}
            </button>

            {aiError && (
              <div style={{ fontSize: 12, color: "var(--flow-reject)" }}>{aiError}</div>
            )}

            {aiResult && (
              <div
                style={{
                  marginTop: 4,
                  paddingTop: 8,
                  borderTop: "1px solid var(--border-subtle)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  fontSize: 12.5,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
                  <span style={{ color: "var(--flow-rx-base)", fontWeight: 600 }}>
                    {aiResult.verdict}
                  </span>
                  <span style={{ color: "var(--text-muted)" }}>{aiResult.mode}</span>
                </div>
                <div style={{ color: "var(--text-primary)", lineHeight: 1.55 }}>
                  {aiResult.summary}
                </div>
                <div style={{ color: "var(--text-secondary)", fontSize: 12, lineHeight: 1.5 }}>
                  建议：{aiResult.recommendation}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}
