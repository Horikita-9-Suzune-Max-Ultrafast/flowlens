import { ArrowDown, ArrowUp, Search, ShieldAlert, ShieldCheck } from "lucide-react";
import { useMemo, useState } from "react";
import { AppIcon } from "../components/AppIcon";
import type {
  AppTrafficSummary,
  CollectorMode,
  RateUnit,
  TrafficLogEntry,
} from "../types/flowlens";
import {
  formatBytes,
  formatRate,
  formatRecordingDuration,
  policyLabel,
} from "../utils/format";

interface AppRankingLensProps {
  rankings: AppTrafficSummary[];
  logs: TrafficLogEntry[];
  globalRxBps: number;
  globalTxBps: number;
  totalRxBytes: number;
  totalTxBytes: number;
  todayRecordedSecs: number;
  activeConnections: number;
  mode: CollectorMode;
  isElevated: boolean;
  elevating: boolean;
  elevateMsg: string | null;
  isTauriDesktop: boolean;
  autoElevateTask: boolean;
  autoElevateBusy: boolean;
  rateUnit: RateUnit;
  onRequestElevate: () => void;
  onEnableAutoElevate: () => void;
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
  todayRecordedSecs,
  activeConnections,
  mode,
  isElevated,
  elevating,
  elevateMsg,
  isTauriDesktop,
  autoElevateTask,
  autoElevateBusy,
  rateUnit,
  onRequestElevate,
  onEnableAutoElevate,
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

    const deduped = new Map<string, AppTrafficSummary>();
    for (const r of list) {
      const k = r.processName.toLowerCase();
      const prev = deduped.get(k);
      if (!prev) {
        deduped.set(k, { ...r });
      } else {
        prev.rxBps += r.rxBps;
        prev.txBps += r.txBps;
        prev.rxBytes += r.rxBytes;
        prev.txBytes += r.txBytes;
        prev.activeFlows += r.activeFlows;
        prev.proxyCount += r.proxyCount;
        prev.directCount += r.directCount;
        prev.rejectCount += r.rejectCount;
        prev.highRisk = prev.highRisk || r.highRisk;
      }
    }

    const sorted = Array.from(deduped.values()).sort((a, b) => {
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
      className="fl-view-enter"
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
              当前为普通用户态连接快照（未提权无法读取内核字节速率）。点击右侧按钮提权启用原生 ETW 字节计量。
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0, flexWrap: "wrap" }}>
            {elevateMsg && (
              <span style={{ fontSize: 12, color: "var(--flow-rx-base)" }}>{elevateMsg}</span>
            )}
            {isTauriDesktop && !autoElevateTask ? (
              <>
                <button
                  type="button"
                  className="fl-btn fl-btn-primary"
                  disabled={autoElevateBusy || elevating}
                  onClick={onEnableAutoElevate}
                  title="首次确认 1 次 UAC 注册 Windows 计划任务，之后开机与日常启动均自动免弹窗提权"
                >
                  <ShieldCheck size={14} />
                  {autoElevateBusy ? "正在配置免 UAC..." : "开启永久免 UAC 提权"}
                </button>
                <button
                  type="button"
                  className="fl-btn"
                  disabled={elevating || autoElevateBusy}
                  onClick={onRequestElevate}
                >
                  {elevating ? "正在提权..." : "仅本次提权"}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="fl-btn fl-btn-primary"
                disabled={elevating}
                onClick={onRequestElevate}
              >
                <ShieldCheck size={14} />
                {elevating
                  ? "正在拉起高权限引擎..."
                  : autoElevateTask
                    ? "立即免弹窗启用实时速率"
                    : "一键提权启用实时速率"}
              </button>
            )}
          </div>
        </div>
      )}

      {/* 4-Metric KPI Strip including Honest Daily Recorded Total */}
      <div className="tabular fl-kpi-grid">
        <div
          className="surface-panel fl-kpi-card"
          title="仅统计 FlowLens 运行与后台驻留期间的真实字节增量，每日 00:00 自动归零"
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
            <span style={{ fontSize: 12, color: "var(--text-secondary)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {mode === "replayMock" ? "会话累计总流量" : "今日已记录总流量"}
            </span>
            {mode !== "replayMock" && (
              <span className="fl-kpi-sub-extra" style={{ fontSize: 11.5, color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                已运行记录 {formatRecordingDuration(todayRecordedSecs)}
              </span>
            )}
          </div>
          <div style={{ fontSize: 17, fontWeight: 700, color: "var(--text-primary)", marginTop: 2 }}>
            {formatBytes(totalCumulative)}
          </div>
          <div style={{ fontSize: 11.5, marginTop: 2, color: "var(--text-muted)", display: "flex", justifyContent: "space-between", gap: 6, whiteSpace: "nowrap", overflow: "hidden" }}>
            <span>
              <span style={{ color: "var(--flow-rx-shift)" }}>↓ {formatBytes(totalRxBytes)}</span>
              <span style={{ marginLeft: 8, color: "var(--flow-tx-base)" }}>↑ {formatBytes(totalTxBytes)}</span>
            </span>
            {mode !== "replayMock" && (
              <span className="fl-kpi-sub-extra" style={{ color: "var(--text-muted)" }}>仅计后台运行期</span>
            )}
          </div>
        </div>

        <div className="surface-panel fl-kpi-card">
          <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>当前实时速率</div>
          <div style={{ fontSize: 16.5, fontWeight: 700, color: "var(--flow-rx-shift)", marginTop: 2, whiteSpace: "nowrap" }}>
            ↓ {formatRate(globalRxBps, rateUnit)}
          </div>
          <div style={{ fontSize: 12, fontWeight: 600, color: "var(--flow-tx-base)", marginTop: 1, whiteSpace: "nowrap" }}>
            ↑ {formatRate(globalTxBps, rateUnit)}
          </div>
        </div>

        <div className="surface-panel fl-kpi-card">
          <div style={{ fontSize: 12, color: "var(--text-secondary)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {sortBy === "totalBytes" ? "累计最耗流量应用" : "当前最耗带宽应用"}
          </div>
          <div
            style={{
              fontSize: 14.5,
              fontWeight: 600,
              marginTop: 4,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {topApp ? `${topApp.displayName} ${topAppShare > 0 ? `${topAppShare}%` : ""}` : "暂无活跃应用"}
          </div>
          <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {topApp ? `今日累计 ${formatBytes(topApp.rxBytes + topApp.txBytes)}` : "等待采集"}
          </div>
        </div>

        <div className="surface-panel fl-kpi-card">
          <div style={{ fontSize: 12, color: "var(--text-secondary)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            联网应用与连接
          </div>
          <div style={{ fontSize: 17, fontWeight: 700, marginTop: 2, whiteSpace: "nowrap" }}>
            {rows.length} 个应用{" "}
            <span style={{ fontSize: 12, fontWeight: 500, color: "var(--text-secondary)" }}>
              / {activeConnections} 连接
            </span>
          </div>
          <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {isElevated ? "ETW 内核计量已生效" : mode === "replayMock" ? "全场景演示数据" : "用户态连接模式"}
          </div>
        </div>
      </div>

      {/* Main Split Stage: Left Full Ranking Table + Right Selected App Flow Breakdown */}
      <div className="fl-ranking-split">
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
                maxWidth: "100%",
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
                const isIdleToday = row.activeFlows === 0;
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
                    className="fl-ranking-row fl-row-hover"
                    data-active={active}
                    onClick={() => setSelectedAppKey(rowKey)}
                    style={{
                      background: active ? "var(--bg-active)" : "transparent",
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
                      <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                        <span
                          className="fl-app-icon-well"
                          style={{
                            color: row.highRisk
                              ? "var(--flow-reject)"
                              : isIdleToday
                                ? "var(--text-muted)"
                                : "var(--flow-rx-base)",
                            background: row.highRisk
                              ? "var(--accent-reject-soft)"
                              : isIdleToday
                                ? "var(--bg-elevated)"
                                : "var(--accent-rx-soft)",
                            borderColor: "transparent",
                          }}
                        >
                          <AppIcon iconKey={row.iconKey} size={14} />
                        </span>
                        <span
                          style={{
                            fontSize: 13.5,
                            fontWeight: 600,
                            color: row.highRisk
                              ? "var(--flow-reject)"
                              : isIdleToday
                                ? "var(--text-secondary)"
                                : "var(--text-primary)",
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
                            className="fl-bar-smooth"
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
                            className="fl-bar-smooth"
                            style={{
                              width: `${Math.min(100 - barRxPct, barTxPct)}%`,
                              background: "var(--flow-tx-base)",
                            }}
                          />
                        )}
                      </div>
                    </div>

                    <div
                      className="tabular fl-ranking-conn-col"
                      style={{
                        fontSize: 12,
                        color: "var(--text-secondary)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 2,
                      }}
                    >
                      {isIdleToday ? (
                        <>
                          <span style={{ color: "var(--text-muted)", fontWeight: 500 }}>今日空闲</span>
                          <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                            历史已计入今日账本
                          </span>
                        </>
                      ) : (
                        <>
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
                        </>
                      )}
                    </div>

                    <div className="tabular" style={{ textAlign: "right", flexShrink: 0 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 700, color: "var(--text-primary)", whiteSpace: "nowrap" }}>
                        {sortBy === "totalBytes"
                          ? formatBytes(combinedBytes)
                          : isIdleToday
                            ? "空闲"
                            : formatRate(combinedBps, rateUnit)}
                        {sharePct > 0 && (
                          <span style={{ marginLeft: 6, fontSize: 12, fontWeight: 500, color: "var(--text-secondary)" }}>
                            {sharePct}%
                          </span>
                        )}
                      </div>
                      <div className="fl-ranking-rxtx">
                        <span style={{ color: "var(--flow-rx-shift)" }}>
                          <ArrowDown size={10} style={{ display: "inline", verticalAlign: "middle" }} />
                          {formatBytes(row.rxBytes)}
                        </span>
                        <span style={{ marginLeft: 6, color: "var(--flow-tx-base)" }}>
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
                  {activeApp.processName} 今日累计 {formatBytes(activeApp.rxBytes + activeApp.txBytes)}
                </div>
              </div>

              <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                {activeAppFlows.length === 0 ? (
                  <div style={{ padding: 14, fontSize: 12.5, color: "var(--text-muted)", lineHeight: 1.55 }}>
                    {activeApp.activeFlows === 0
                      ? "该应用当前处于今日空闲状态（无活跃连接），上方为其今日运行期间累计记录的流量，可点击下方按钮在日志中心检索历史记录。"
                      : "该应用的近期明细已归档至日志中心，可点击下方按钮查看完整记录。"}
                  </div>
                ) : (
                  activeAppFlows.slice(0, 20).map((f) => {
                    const pol = policyLabel(f.policyAction, f.proxyNode);
                    return (
                      <button
                        key={f.id}
                        type="button"
                        className="fl-row-hover"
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
                            {formatRate(f.rxBps + f.txBps, rateUnit)} / {formatBytes(f.rxBytes + f.txBytes)}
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
