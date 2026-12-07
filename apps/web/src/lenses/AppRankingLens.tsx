import { ArrowDown, ArrowUp, Search, ShieldAlert, ShieldCheck } from "lucide-react";
import { useMemo, useState } from "react";
import { AppIcon } from "../components/AppIcon";
import type { AppTrafficSummary, CollectorMode, TrafficLogEntry } from "../types/flowlens";
import { formatBytes, formatRate, policyLabel } from "../utils/format";

interface AppRankingLensProps {
  rankings: AppTrafficSummary[];
  logs: TrafficLogEntry[];
  globalRxBps: number;
  globalTxBps: number;
  totalRxBytes: number;
  totalTxBytes: number;
  activeConnections: number;
  mode: CollectorMode;
  isElevated: boolean;
  elevating: boolean;
  elevateMsg: string | null;
  onRequestElevate: () => void;
  onSelectFlow: (entry: TrafficLogEntry) => void;
  onJumpToAppLogs: (processName: string) => void;
}

type SortKey = "totalRate" | "rxRate" | "txRate" | "totalBytes" | "connections";

export function AppRankingLens({
  rankings,
  logs,
  globalRxBps,
  globalTxBps,
  totalRxBytes,
  totalTxBytes,
  activeConnections,
  mode,
  isElevated,
  elevating,
  elevateMsg,
  onRequestElevate,
  onSelectFlow,
  onJumpToAppLogs,
}: AppRankingLensProps) {
  const [sortBy, setSortBy] = useState<SortKey>("totalRate");
  const [search, setSearch] = useState("");
  const [selectedAppKey, setSelectedAppKey] = useState<string | null>(null);

  const { rows, maxMetric, totalSumBytes } = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = rankings.filter((r) => {
      if (!q) return true;
      return (
        r.displayName.toLowerCase().includes(q) ||
        r.processName.toLowerCase().includes(q) ||
        (r.svchostService?.toLowerCase().includes(q) ?? false)
      );
    });

    const metricOf = (r: AppTrafficSummary): number => {
      switch (sortBy) {
        case "rxRate":
          return r.rxBps;
        case "txRate":
          return r.txBps;
        case "totalBytes":
          return r.rxBytes + r.txBytes;
        case "connections":
          return r.activeFlows;
        default:
          return r.rxBps + r.txBps;
      }
    };

    const sorted = [...list].sort((a, b) => {
      const diff = metricOf(b) - metricOf(a);
      if (diff !== 0) return diff;
      const bytesDiff = b.rxBytes + b.txBytes - (a.rxBytes + a.txBytes);
      if (bytesDiff !== 0) return bytesDiff;
      return b.activeFlows - a.activeFlows;
    });

    const peak = Math.max(0, ...sorted.map(metricOf));
    const sumBytes = sorted.reduce((acc, r) => acc + r.rxBytes + r.txBytes, 0);
    return { rows: sorted, maxMetric: peak, totalSumBytes: sumBytes };
  }, [rankings, sortBy, search]);

  const activeApp =
    rows.find((r) => r.processName.toLowerCase() === selectedAppKey) ?? rows[0] ?? null;

  const activeAppFlows = useMemo(() => {
    if (!activeApp) return [];
    const target = activeApp.processName.toLowerCase();
    const dedup = new Map<string, TrafficLogEntry>();
    for (const l of logs) {
      if (l.process.name.toLowerCase() !== target) continue;
      const prev = dedup.get(l.id);
      if (!prev || l.timestampMs > prev.timestampMs) {
        dedup.set(l.id, l);
      }
    }
    return Array.from(dedup.values()).sort(
      (a, b) =>
        b.rxBps + b.txBps - (a.rxBps + a.txBps) ||
        b.rxBytes + b.txBytes - (a.rxBytes + a.txBytes)
    );
  }, [activeApp, logs]);

  const totalCombinedBps = globalRxBps + globalTxBps;
  const totalCumulative = totalRxBytes + totalTxBytes;
  const topApp = rows[0];
  const topAppShare =
    topApp && sortBy === "totalBytes" && totalSumBytes > 0
      ? Math.round(((topApp.rxBytes + topApp.txBytes) / totalSumBytes) * 100)
      : topApp && totalCombinedBps > 0
        ? Math.round(((topApp.rxBps + topApp.txBps) / totalCombinedBps) * 100)
        : 0;

  const needsElevationNotice = mode === "ipHelperFallback" && !isElevated;

  return (
    <section
      aria-label="应用带宽占比排行主视图"
      style={{
        flex: 1,
        minHeight: 0,
        padding: "12px 16px 10px",
        display: "flex",
        flexDirection: "column",
        gap: 12,
        overflow: "hidden",
      }}
    >
      {/* Unprivileged real-time mode notice */}
      {needsElevationNotice && (
        <div
          className="surface-panel"
          style={{
            padding: "9px 14px",
            borderRadius: "var(--radius-inner)",
            borderLeft: "3px solid var(--flow-tx-base)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
            flexShrink: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, fontSize: 12.5 }}>
            <ShieldAlert size={16} style={{ color: "var(--flow-tx-base)", flexShrink: 0 }} />
            <span>
              当前为普通用户态连接快照（未提权无法读取内核字节速率）。请双击项目根目录 Start-FlowLens-Admin.bat 或点击右侧按钮提权启用原生 ETW 字节计量。
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
            {elevateMsg && (
              <span style={{ fontSize: 12, color: "var(--flow-rx-shift)" }}>{elevateMsg}</span>
            )}
            <button
              type="button"
              className="fl-btn"
              style={{
                borderColor: "var(--flow-rx-shift)",
                color: "var(--flow-rx-shift)",
              }}
              disabled={elevating}
              onClick={onRequestElevate}
            >
              <ShieldCheck size={14} />
              {elevating ? "正在拉起 UAC 提权..." : "一键提权启用实时速率"}
            </button>
          </div>
        </div>
      )}

      {/* 4-Metric KPI Strip including Persistent Today's Cumulative Traffic Total */}
      <div
        className="tabular"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(185px, 1fr))",
          gap: 10,
          flexShrink: 0,
        }}
      >
        <div className="surface-panel" style={{ padding: "10px 14px", borderRadius: "var(--radius-inner)" }}>
          <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
            {mode === "replayMock" ? "会话累计总流量" : "今日累计总流量"}
          </div>
          <div style={{ fontSize: 18, fontWeight: 700, color: "var(--text-primary)", marginTop: 2 }}>
            {formatBytes(totalCumulative)}
          </div>
          <div style={{ fontSize: 11.5, marginTop: 2, color: "var(--text-muted)" }}>
            <span style={{ color: "var(--flow-rx-shift)" }}>↓ {formatBytes(totalRxBytes)}</span>
            <span style={{ marginLeft: 10, color: "var(--flow-tx-base)" }}>↑ {formatBytes(totalTxBytes)}</span>
          </div>
        </div>

        <div className="surface-panel" style={{ padding: "10px 14px", borderRadius: "var(--radius-inner)" }}>
          <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>当前实时速率</div>
          <div style={{ fontSize: 17, fontWeight: 700, color: "var(--flow-rx-shift)", marginTop: 2 }}>
            ↓ {formatRate(globalRxBps)}
          </div>
          <div style={{ fontSize: 12, fontWeight: 600, color: "var(--flow-tx-base)", marginTop: 1 }}>
            ↑ {formatRate(globalTxBps)}
          </div>
        </div>

        <div className="surface-panel" style={{ padding: "10px 14px", borderRadius: "var(--radius-inner)" }}>
          <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
            {sortBy === "totalBytes" ? "累计最耗流量应用" : "当前最耗带宽应用"}
          </div>
          <div
            style={{
              fontSize: 15,
              fontWeight: 600,
              marginTop: 5,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {topApp ? `${topApp.displayName} ${topAppShare > 0 ? `${topAppShare}%` : ""}` : "暂无活跃应用"}
          </div>
          <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2 }}>
            {topApp ? `累计 ${formatBytes(topApp.rxBytes + topApp.txBytes)}` : "等待采集"}
          </div>
        </div>

        <div className="surface-panel" style={{ padding: "10px 14px", borderRadius: "var(--radius-inner)" }}>
          <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>联网应用与连接（已剔除自身环回）</div>
          <div style={{ fontSize: 18, fontWeight: 700, marginTop: 2 }}>
            {rows.length} 个应用{" "}
            <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--text-secondary)" }}>
              / {activeConnections} 连接
            </span>
          </div>
          <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2 }}>
            {isElevated ? "ETW 内核计量已生效" : mode === "replayMock" ? "全场景演示数据" : "用户态连接模式"}
          </div>
        </div>
      </div>

      {/* Main Split Stage: Left Full Ranking Table + Right Selected App Flow Breakdown */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "grid",
          gridTemplateColumns: "minmax(0, 1fr) minmax(290px, 340px)",
          gap: 12,
          overflow: "hidden",
        }}
      >
        <div
          className="surface-panel"
          style={{
            borderRadius: "var(--radius-outer)",
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
            minHeight: 0,
          }}
        >
          <div
            style={{
              padding: "10px 14px",
              borderBottom: "1px solid var(--border-subtle)",
              background: "var(--bg-elevated)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              flexWrap: "wrap",
              flexShrink: 0,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <h1 style={{ margin: 0, fontSize: 14.5, fontWeight: 600 }}>应用带宽占比排行</h1>
              <div className="fl-segmented" role="tablist" aria-label="排序维度">
                {(
                  [
                    ["totalRate", "总速率"],
                    ["rxRate", "下行"],
                    ["txRate", "上行"],
                    ["totalBytes", "累计流量"],
                    ["connections", "连接数"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className="fl-seg-item"
                    data-active={sortBy === key}
                    onClick={() => setSortBy(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div
              style={{
                width: 196,
                height: 28,
                display: "flex",
                alignItems: "center",
                gap: 6,
                padding: "0 8px",
                borderRadius: "var(--radius-control)",
                border: "1px solid var(--border-subtle)",
                background: "var(--bg-input)",
              }}
            >
              <Search size={13} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="筛选应用或进程..."
                style={{
                  flex: 1,
                  minWidth: 0,
                  border: "none",
                  outline: "none",
                  background: "transparent",
                  color: "var(--text-primary)",
                  fontSize: 12.5,
                }}
              />
            </div>
          </div>

          <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
            {rows.length === 0 ? (
              <div style={{ padding: 36, textAlign: "center", color: "var(--text-secondary)" }}>
                暂无匹配的联网应用
              </div>
            ) : (
              rows.map((row, idx) => {
                const rowKey = row.processName.toLowerCase();
                const combinedBps = row.rxBps + row.txBps;
                const combinedBytes = row.rxBytes + row.txBytes;
                const active = activeApp?.processName.toLowerCase() === rowKey;
                const sharePct =
                  sortBy === "totalBytes"
                    ? totalSumBytes > 0
                      ? Math.round((combinedBytes / totalSumBytes) * 100)
                      : 0
                    : totalCombinedBps > 0
                      ? Math.round((combinedBps / totalCombinedBps) * 100)
                      : 0;

                let barRxPct = 0;
                let barTxPct = 0;
                if (maxMetric > 0) {
                  if (sortBy === "totalBytes") {
                    barRxPct = (row.rxBytes / maxMetric) * 100;
                    barTxPct = (row.txBytes / maxMetric) * 100;
                  } else if (sortBy === "connections") {
                    barRxPct = (row.activeFlows / maxMetric) * 100;
                  } else if (sortBy === "rxRate") {
                    barRxPct = (row.rxBps / maxMetric) * 100;
                  } else if (sortBy === "txRate") {
                    barTxPct = (row.txBps / maxMetric) * 100;
                  } else {
                    barRxPct = (row.rxBps / maxMetric) * 100;
                    barTxPct = (row.txBps / maxMetric) * 100;
                  }
                }

                return (
                  <div
                    key={rowKey}
                    onClick={() => setSelectedAppKey(rowKey)}
                    style={{
                      padding: "11px 14px",
                      borderBottom: "1px solid var(--border-subtle)",
                      background: active ? "var(--bg-active)" : "transparent",
                      cursor: "pointer",
                      display: "grid",
                      gridTemplateColumns: "28px minmax(180px, 1fr) 144px 168px",
                      alignItems: "center",
                      gap: 12,
                      transition: "background-color 140ms ease",
                    }}
                  >
                    <span
                      className="tabular"
                      style={{
                        fontSize: 12.5,
                        fontWeight: 600,
                        color:
                          idx < 3 && (combinedBps > 0 || combinedBytes > 0)
                            ? "var(--text-primary)"
                            : "var(--text-muted)",
                      }}
                    >
                      {String(idx + 1).padStart(2, "0")}
                    </span>

                    <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 5 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                        <AppIcon iconKey={row.iconKey} size={16} />
                        <span
                          style={{
                            fontSize: 13.5,
                            fontWeight: 600,
                            color: row.highRisk ? "var(--flow-reject)" : "var(--text-primary)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {row.displayName}
                        </span>
                        <span
                          className="mono"
                          style={{
                            fontSize: 12,
                            color: "var(--text-muted)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {row.processName}
                        </span>
                      </div>

                      <div
                        style={{
                          height: 4,
                          borderRadius: 2,
                          background: "var(--bg-input)",
                          overflow: "hidden",
                          display: "flex",
                        }}
                      >
                        {barRxPct > 0 && (
                          <div
                            style={{
                              width: `${Math.min(100, barRxPct)}%`,
                              background: row.highRisk
                                ? "var(--flow-reject)"
                                : "var(--flow-rx-shift)",
                            }}
                          />
                        )}
                        {barTxPct > 0 && (
                          <div
                            style={{
                              width: `${Math.min(100 - barRxPct, barTxPct)}%`,
                              background: "var(--flow-tx-base)",
                            }}
                          />
                        )}
                      </div>
                    </div>

                    <div
                      className="tabular"
                      style={{
                        fontSize: 12,
                        color: "var(--text-secondary)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 2,
                      }}
                    >
                      <span>{row.activeFlows} 条活跃连接</span>
                      <div style={{ display: "flex", gap: 8 }}>
                        {row.proxyCount > 0 && (
                          <span style={{ color: "var(--flow-rx-shift)" }}>代理 {row.proxyCount}</span>
                        )}
                        {row.directCount > 0 && (
                          <span style={{ color: "var(--flow-direct)" }}>直连 {row.directCount}</span>
                        )}
                        {row.rejectCount > 0 && (
                          <span style={{ color: "var(--flow-reject)" }}>拦截 {row.rejectCount}</span>
                        )}
                      </div>
                    </div>

                    <div className="tabular" style={{ textAlign: "right" }}>
                      <div style={{ fontSize: 13.5, fontWeight: 700, color: "var(--text-primary)" }}>
                        {sortBy === "totalBytes" ? formatBytes(combinedBytes) : formatRate(combinedBps)}
                        {sharePct > 0 && (
                          <span style={{ marginLeft: 6, fontSize: 12, fontWeight: 500, color: "var(--text-secondary)" }}>
                            {sharePct}%
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2 }}>
                        <span style={{ color: "var(--flow-rx-shift)" }}>
                          <ArrowDown size={10} style={{ display: "inline", verticalAlign: "middle" }} />
                          {formatBytes(row.rxBytes)}
                        </span>
                        <span style={{ marginLeft: 8, color: "var(--flow-tx-base)" }}>
                          <ArrowUp size={10} style={{ display: "inline", verticalAlign: "middle" }} />
                          {formatBytes(row.txBytes)}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right: Selected App Flow Breakdown */}
        <div
          className="surface-panel"
          style={{
            borderRadius: "var(--radius-outer)",
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
            minHeight: 0,
          }}
        >
          {activeApp ? (
            <>
              <div
                style={{
                  padding: "12px 14px",
                  borderBottom: "1px solid var(--border-subtle)",
                  background: "var(--bg-elevated)",
                  flexShrink: 0,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <AppIcon iconKey={activeApp.iconKey} size={17} />
                  <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>
                    {activeApp.displayName} 去向拆解
                  </h2>
                </div>
                <div className="mono" style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 4 }}>
                  {activeApp.processName} 累计 {formatBytes(activeApp.rxBytes + activeApp.txBytes)}
                </div>
              </div>

              <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                {activeAppFlows.length === 0 ? (
                  <div style={{ padding: 14, fontSize: 12.5, color: "var(--text-muted)" }}>
                    该应用的近期明细已归档至日志中心，可点击下方按钮查看完整记录。
                  </div>
                ) : (
                  activeAppFlows.slice(0, 20).map((f) => {
                    const pol = policyLabel(f.policyAction, f.proxyNode);
                    return (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => onSelectFlow(f)}
                        style={{
                          textAlign: "left",
                          padding: "9px 10px",
                          borderRadius: "var(--radius-inner)",
                          border: "1px solid var(--border-subtle)",
                          borderLeft: `3px solid ${pol.colorVar}`,
                          background: "var(--bg-elevated)",
                          color: "var(--text-primary)",
                          cursor: "pointer",
                          display: "flex",
                          flexDirection: "column",
                          gap: 3,
                        }}
                      >
                        <div
                          className="mono"
                          style={{
                            fontSize: 12.5,
                            fontWeight: 600,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {f.remoteHost}:{f.remotePort}
                        </div>
                        <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                          {f.serviceName}
                        </div>
                        <div
                          className="tabular"
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            fontSize: 11.5,
                            marginTop: 2,
                          }}
                        >
                          <span style={{ color: pol.colorVar }}>
                            {pol.title} {pol.sub}
                          </span>
                          <span style={{ color: "var(--text-primary)", fontWeight: 600 }}>
                            {formatRate(f.rxBps + f.txBps)} / {formatBytes(f.rxBytes + f.txBytes)}
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              <div
                style={{
                  padding: 10,
                  borderTop: "1px solid var(--border-subtle)",
                  flexShrink: 0,
                }}
              >
                <button
                  type="button"
                  className="fl-btn"
                  style={{ width: "100%" }}
                  onClick={() => onJumpToAppLogs(activeApp.processName)}
                >
                  在日志中心查看 {activeApp.processName} 全部记录
                </button>
              </div>
            </>
          ) : (
            <div style={{ padding: 24, color: "var(--text-secondary)", fontSize: 12.5 }}>
              点击左侧任意应用查看其详细外联去向
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
