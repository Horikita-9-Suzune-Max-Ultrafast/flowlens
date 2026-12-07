import {
  ArrowDownUp,
  Download,
  Eraser,
  Layers,
  Pause,
  Play,
  Search,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { buildExportUrl, queryLogs } from "../api/client";
import { AppIcon } from "../components/AppIcon";
import type { PolicyAction, TrafficLogEntry } from "../types/flowlens";
import {
  collapseLogRows,
  formatBytes,
  formatClock,
  formatDuration,
  policyLabel,
} from "../utils/format";

interface LogCenterLensProps {
  liveLogs: TrafficLogEntry[];
  selectedFlowId: string | null;
  initialSearch?: string;
  onSelectLog: (entry: TrafficLogEntry) => void;
}

type PolicyFilter = "all" | PolicyAction | "anomaly";

export function LogCenterLens({
  liveLogs,
  selectedFlowId,
  initialSearch,
  onSelectLog,
}: LogCenterLensProps) {
  const [sourceMode, setSourceMode] = useState<"live" | "history">("live");
  const [policyFilter, setPolicyFilter] = useState<PolicyFilter>("all");
  const [searchText, setSearchText] = useState(initialSearch ?? "");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [collapseDupes, setCollapseDupes] = useState(true);
  const [paused, setPaused] = useState(false);
  const [newestFirst, setNewestFirst] = useState(true);
  const [clearedBeforeMs, setClearedBeforeMs] = useState(0);
  const [expandedGroupKey, setExpandedGroupKey] = useState<string | null>(null);

  const [frozenLogs, setFrozenLogs] = useState<TrafficLogEntry[]>([]);
  const [historyLogs, setHistoryLogs] = useState<TrafficLogEntry[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [logDir, setLogDir] = useState<string>("");
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);

  useEffect(() => {
    if (initialSearch !== undefined) {
      setSearchText(initialSearch);
    }
  }, [initialSearch]);

  // Instant keyboard pause/resume via Space
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName;
      if (
        e.code === "Space" &&
        tag !== "INPUT" &&
        tag !== "TEXTAREA" &&
        tag !== "SELECT" &&
        !(document.activeElement as HTMLElement | null)?.isContentEditable
      ) {
        e.preventDefault();
        setPaused((prev) => {
          if (!prev) setFrozenLogs(liveLogs);
          return !prev;
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [liveLogs]);

  // Query persistent SQLite FTS5 store when in History mode
  useEffect(() => {
    if (sourceMode !== "history") return;
    let cancelled = false;
    setLoadingHistory(true);
    const timer = window.setTimeout(() => {
      queryLogs({
        q: searchText || undefined,
        policy:
          policyFilter !== "all" && policyFilter !== "anomaly"
            ? policyFilter
            : undefined,
        riskOnly: policyFilter === "anomaly",
        limit: 400,
      })
        .then((res) => {
          if (!cancelled) {
            setHistoryLogs(res.items);
            setHistoryTotal(res.total);
            setLogDir(res.logDir);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLoadingHistory(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [sourceMode, searchText, policyFilter]);

  const rawEntries = sourceMode === "history" ? historyLogs : paused ? frozenLogs : liveLogs;

  const filteredEntries = useMemo(() => {
    let list = rawEntries.filter((e) => e.timestampMs > clearedBeforeMs);

    if (policyFilter === "anomaly") {
      list = list.filter((e) => e.riskLevel === "high" || e.riskLevel === "medium");
    } else if (policyFilter !== "all") {
      list = list.filter((e) => e.policyAction === policyFilter);
    }

    const q = searchText.trim();
    if (q) {
      let matcher: ((haystack: string) => boolean) | null = null;
      if (useRegex) {
        try {
          const re = new RegExp(q, caseSensitive ? "" : "i");
          matcher = (s) => re.test(s);
        } catch {
          matcher = () => false;
        }
      } else if (wholeWord) {
        const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const re = new RegExp(`\\b${escaped}\\b`, caseSensitive ? "" : "i");
        matcher = (s) => re.test(s);
      } else {
        const needle = caseSensitive ? q : q.toLowerCase();
        matcher = (s) => (caseSensitive ? s : s.toLowerCase()).includes(needle);
      }

      list = list.filter((e) => {
        const blob = `${e.process.name} ${e.process.displayName} ${e.remoteHost} ${e.remoteIp} ${e.remotePort} ${e.serviceName} ${e.humanSummary} ${e.routeChannel} ${e.matchedRule ?? ""} ${e.geo.countryName}`;
        return matcher!(blob);
      });
    }

    const sorted = [...list].sort((a, b) =>
      newestFirst ? b.timestampMs - a.timestampMs : a.timestampMs - b.timestampMs
    );
    return sorted;
  }, [
    rawEntries,
    clearedBeforeMs,
    policyFilter,
    searchText,
    caseSensitive,
    wholeWord,
    useRegex,
    newestFirst,
  ]);

  const rows = useMemo(
    () => collapseLogRows(filteredEntries, collapseDupes),
    [filteredEntries, collapseDupes]
  );

  const maxRowBytes = useMemo(
    () => Math.max(1024, ...rows.map((r) => r.totalRxBytes + r.totalTxBytes)),
    [rows]
  );

  const handleTogglePause = () => {
    setPaused((prev) => {
      if (!prev) setFrozenLogs(liveLogs);
      return !prev;
    });
  };

  const triggerExport = (fmt: "csv" | "jsonl" | "md") => {
    setExportMenuOpen(false);
    const url = buildExportUrl(fmt, {
      q: searchText || undefined,
      policy:
        policyFilter !== "all" && policyFilter !== "anomaly" ? policyFilter : "all",
      riskOnly: policyFilter === "anomaly",
    });
    window.open(url, "_blank", "noopener");
  };

  return (
    <section
      aria-label="实时流量去向日志与审计中心"
      className="fl-view-enter"
      style={{
        flex: 1,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        padding: "12px 16px",
        gap: 10,
        overflow: "hidden",
      }}
    >
      {/* Top Toolbar: Policy Segmented Filter + Search (Aa / ab / .*) + Operational Controls */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          flexWrap: "wrap",
          flexShrink: 0,
        }}
      >
        <div className="fl-segmented" role="tablist" aria-label="日志数据源">
          <button
            type="button"
            className="fl-seg-item"
            data-active={sourceMode === "live"}
            onClick={() => setSourceMode("live")}
          >
            实时滚屏
          </button>
          <button
            type="button"
            className="fl-seg-item"
            data-active={sourceMode === "history"}
            onClick={() => setSourceMode("history")}
          >
            历史全库
          </button>
        </div>

        <div className="fl-segmented" role="tablist" aria-label="去向策略筛选">
          {(
            [
              ["all", "全部"],
              ["proxy", "走代理"],
              ["direct", "直连"],
              ["reject", "已拦截"],
              ["anomaly", "异常"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="fl-seg-item"
              data-active={policyFilter === id}
              onClick={() => setPolicyFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Search box preserving Aa / ab / .* precision toggles */}
        <div
          style={{
            flex: 1,
            minWidth: 210,
            height: 30,
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "0 8px",
            borderRadius: "var(--radius-control)",
            border: "1px solid var(--border-subtle)",
            background: "var(--bg-input)",
          }}
        >
          <Search size={14} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
          <input
            type="text"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="过滤进程、域名、人话用途或命中规则..."
            style={{
              flex: 1,
              minWidth: 0,
              border: "none",
              outline: "none",
              background: "transparent",
              color: "var(--text-primary)",
              fontSize: 13,
            }}
          />
          <button
            type="button"
            title="区分大小写"
            onClick={() => setCaseSensitive((v) => !v)}
            style={{
              border: "none",
              borderRadius: 4,
              padding: "2px 5px",
              fontSize: 11.5,
              fontWeight: 600,
              cursor: "pointer",
              background: caseSensitive ? "var(--bg-active)" : "transparent",
              color: caseSensitive ? "var(--flow-rx-base)" : "var(--text-muted)",
            }}
          >
            Aa
          </button>
          <button
            type="button"
            title="全词匹配"
            onClick={() => setWholeWord((v) => !v)}
            style={{
              border: "none",
              borderRadius: 4,
              padding: "2px 5px",
              fontSize: 11.5,
              fontWeight: 600,
              cursor: "pointer",
              background: wholeWord ? "var(--bg-active)" : "transparent",
              color: wholeWord ? "var(--flow-rx-base)" : "var(--text-muted)",
            }}
          >
            ab
          </button>
          <button
            type="button"
            title="正则表达式"
            onClick={() => setUseRegex((v) => !v)}
            style={{
              border: "none",
              borderRadius: 4,
              padding: "2px 5px",
              fontSize: 11.5,
              fontWeight: 600,
              cursor: "pointer",
              background: useRegex ? "var(--bg-active)" : "transparent",
              color: useRegex ? "var(--flow-rx-base)" : "var(--text-muted)",
            }}
          >
            .*
          </button>
        </div>

        <button
          type="button"
          className="fl-btn"
          style={{
            borderColor: collapseDupes ? "var(--flow-rx-base)" : undefined,
            color: collapseDupes ? "var(--flow-rx-base)" : undefined,
          }}
          onClick={() => setCollapseDupes((v) => !v)}
          title="合并短时间相同进程与目标的重复刷屏日志"
        >
          <Layers size={14} />
          折叠重复 ×N
        </button>

        {sourceMode === "live" && (
          <button
            type="button"
            className="fl-btn"
            onClick={handleTogglePause}
            title="快捷键 Space 暂停或继续滚动"
          >
            {paused ? <Play size={14} /> : <Pause size={14} />}
            {paused ? "继续" : "暂停"}
          </button>
        )}

        <button
          type="button"
          className="fl-btn"
          style={{ width: 32, padding: 0 }}
          onClick={() => setNewestFirst((v) => !v)}
          title={newestFirst ? "当前：最新在前" : "当前：最早在前"}
        >
          <ArrowDownUp size={14} />
        </button>

        <button
          type="button"
          className="fl-btn"
          onClick={() => setClearedBeforeMs(Date.now())}
          title="仅清空当前视口，不删除硬盘上的 SQLite 与 JSONL 归档"
        >
          <Eraser size={14} />
          清空视口
        </button>

        <div style={{ position: "relative" }}>
          <button
            type="button"
            className="fl-btn"
            onClick={() => setExportMenuOpen((v) => !v)}
          >
            <Download size={14} />
            导出
          </button>
          {exportMenuOpen && (
            <div
              className="surface-panel"
              style={{
                position: "absolute",
                right: 0,
                top: 34,
                width: 172,
                padding: 4,
                borderRadius: "var(--radius-inner)",
                zIndex: 30,
                display: "flex",
                flexDirection: "column",
                gap: 2,
              }}
            >
              <button
                type="button"
                className="fl-seg-item"
                style={{ textAlign: "left", height: 30 }}
                onClick={() => triggerExport("csv")}
              >
                导出 CSV (Excel 兼容)
              </button>
              <button
                type="button"
                className="fl-seg-item"
                style={{ textAlign: "left", height: 30 }}
                onClick={() => triggerExport("jsonl")}
              >
                导出 JSONL 结构化原档
              </button>
              <button
                type="button"
                className="fl-seg-item"
                style={{ textAlign: "left", height: 30 }}
                onClick={() => triggerExport("md")}
              >
                导出 Markdown 诊断报告
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Structured 5-Column Typographic + Numeric Live Flow Table */}
      <div
        className="surface-panel"
        style={{
          flex: 1,
          minHeight: 0,
          borderRadius: "var(--radius-outer)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {/* Fixed Header */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "84px 128px minmax(150px, 185px) minmax(170px, 1fr) 150px",
            gap: 12,
            padding: "9px 14px",
            borderBottom: "1px solid var(--border-subtle)",
            background: "var(--bg-elevated)",
            fontSize: 12,
            fontWeight: 600,
            color: "var(--text-secondary)",
            flexShrink: 0,
          }}
        >
          <span>时间</span>
          <span>去向策略</span>
          <span>来源进程</span>
          <span>目标与人话用途</span>
          <span style={{ textAlign: "right" }}>实时流量与耗时</span>
        </div>

        {/* Single-Scroll Log Body */}
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto", overflowX: "auto" }}>
          {loadingHistory ? (
            <div style={{ padding: 32, textAlign: "center", color: "var(--text-secondary)" }}>
              正在检索本地 SQLite 审计日志...
            </div>
          ) : rows.length === 0 ? (
            <div style={{ padding: 40, textAlign: "center", color: "var(--text-secondary)" }}>
              当前筛选条件下暂无日志记录
            </div>
          ) : (
            rows.map((row) => {
              const e = row.latest;
              const pol = policyLabel(e.policyAction, e.proxyNode);
              const isSelected = selectedFlowId === e.id;
              const isExpanded = expandedGroupKey === row.key;
              const totalBytes = row.totalRxBytes + row.totalTxBytes;
              const rxPct = totalBytes > 0 ? (row.totalRxBytes / maxRowBytes) * 100 : 0;
              const txPct = totalBytes > 0 ? (row.totalTxBytes / maxRowBytes) * 100 : 0;

              return (
                <div key={row.key} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                  <div
                    className="fl-row-hover"
                    data-active={isSelected}
                    onClick={() => onSelectLog(e)}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "84px 128px minmax(150px, 185px) minmax(170px, 1fr) 150px",
                      gap: 12,
                      padding: "10px 14px",
                      alignItems: "center",
                      cursor: "pointer",
                      background: isSelected ? "var(--bg-active)" : "transparent",
                    }}
                  >
                    {/* Col 1: Time + Collapse ×N */}
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span className="tabular" style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                        {formatClock(e.timestampMs)}
                      </span>
                      {row.count > 1 && (
                        <button
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setExpandedGroupKey(isExpanded ? null : row.key);
                          }}
                          title="点击展开合并的重复请求源端口明细"
                          style={{
                            border: "1px solid var(--border-strong)",
                            borderRadius: 5,
                            background: "var(--bg-elevated)",
                            color: "var(--text-primary)",
                            fontSize: 11.5,
                            fontWeight: 600,
                            padding: "1px 5px",
                            cursor: "pointer",
                          }}
                        >
                          ×{row.count}
                        </button>
                      )}
                    </div>

                    {/* Col 2: Policy & Node Color Rail */}
                    <div
                      style={{
                        borderLeft: `3px solid ${pol.colorVar}`,
                        paddingLeft: 9,
                        minWidth: 0,
                      }}
                    >
                      <div style={{ fontSize: 13, fontWeight: 600, color: pol.colorVar }}>
                        {pol.title}
                      </div>
                      <div
                        className="mono"
                        style={{
                          fontSize: 11.5,
                          color: "var(--text-secondary)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {pol.sub}
                      </div>
                    </div>

                    {/* Col 3: Process Identity + Protocol */}
                    <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                      <AppIcon iconKey={e.process.iconKey} size={16} />
                      <div style={{ minWidth: 0 }}>
                        <div
                          className="mono"
                          style={{
                            fontSize: 13,
                            fontWeight: 600,
                            color:
                              e.riskLevel === "high"
                                ? "var(--flow-reject)"
                                : "var(--text-primary)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {e.process.name}
                        </div>
                        <div
                          style={{
                            fontSize: 12,
                            color: "var(--text-secondary)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {e.protocol} {e.process.displayName}
                        </div>
                      </div>
                    </div>

                    {/* Col 4: Target Host + Human Translation + Folded Rule */}
                    <div style={{ minWidth: 0 }}>
                      <div
                        className="mono"
                        style={{
                          fontSize: 13,
                          fontWeight: 600,
                          color: "var(--text-primary)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {e.remoteHost}:{e.remotePort}
                      </div>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 10,
                          marginTop: 2,
                          fontSize: 12,
                          color: "var(--text-secondary)",
                          overflow: "hidden",
                          whiteSpace: "nowrap",
                        }}
                      >
                        <span
                          style={{
                            color:
                              e.riskLevel === "high"
                                ? "var(--flow-reject)"
                                : "var(--text-secondary)",
                            fontWeight: e.riskLevel === "high" ? 600 : 400,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                        >
                          {e.serviceName}
                        </span>
                        {e.matchedRuleSummary && (
                          <span
                            style={{
                              color: "var(--text-muted)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                            }}
                          >
                            规则 {e.matchedRuleSummary}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Col 5: Tabular Numeric Rx/Tx + Micro Proportion Bar + Status */}
                    <div className="tabular" style={{ textAlign: "right" }}>
                      {e.policyAction === "reject" ? (
                        <>
                          <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text-secondary)" }}>
                            0 B
                          </div>
                          <div style={{ fontSize: 12, color: "var(--flow-reject)" }}>已拦截</div>
                        </>
                      ) : (
                        <>
                          <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                            <span style={{ color: "var(--flow-rx-shift)" }}>
                              ↓ {formatBytes(row.totalRxBytes)}
                            </span>
                            <span style={{ marginLeft: 8, color: "var(--flow-tx-base)" }}>
                              ↑ {formatBytes(row.totalTxBytes)}
                            </span>
                          </div>
                          <div
                            style={{
                              height: 3,
                              marginTop: 4,
                              marginBottom: 3,
                              borderRadius: 2,
                              background: "var(--bg-input)",
                              overflow: "hidden",
                              display: "flex",
                              justifyContent: "flex-end",
                            }}
                          >
                            <span
                              className="fl-bar-smooth"
                              style={{
                                width: `${Math.min(100, rxPct)}%`,
                                background: "var(--flow-rx-shift)",
                              }}
                            />
                            <span
                              className="fl-bar-smooth"
                              style={{
                                width: `${Math.min(100, txPct)}%`,
                                background: "var(--flow-tx-base)",
                              }}
                            />
                          </div>
                          <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                            {e.status === "active"
                              ? `活跃 ${formatDuration(e.durationMs)}`
                              : formatDuration(e.durationMs)}
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Expandable burst occurrence list when clicking ×N */}
                  {isExpanded && row.occurrences.length > 1 && (
                    <div
                      style={{
                        padding: "6px 14px 10px 108px",
                        background: "var(--bg-input)",
                        borderTop: "1px solid var(--border-subtle)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 4,
                      }}
                    >
                      {row.occurrences.map((occ) => (
                        <div
                          key={occ.id}
                          onClick={() => onSelectLog(occ)}
                          className="mono"
                          style={{
                            fontSize: 12,
                            color: "var(--text-secondary)",
                            display: "flex",
                            justifyContent: "space-between",
                            cursor: "pointer",
                          }}
                        >
                          <span>
                            {formatClock(occ.timestampMs)} {occ.localAddr}:{occ.localPort} →{" "}
                            {occ.remoteHost}:{occ.remotePort}
                          </span>
                          <span>{occ.matchedRule || occ.routeChannel}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Clean Footer Status Strip */}
        <div
          className="tabular"
          style={{
            height: 32,
            padding: "0 14px",
            borderTop: "1px solid var(--border-subtle)",
            background: "var(--bg-elevated)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            fontSize: 12,
            color: "var(--text-secondary)",
            flexShrink: 0,
          }}
        >
          <span>
            显示 {rows.length} 条记录
            {sourceMode === "history"
              ? `（历史总命中 ${historyTotal} 条）`
              : paused
                ? "（已冻结滚屏，按 Space 恢复）"
                : "（实时流跟随中）"}
          </span>
          <span className="hidden md:inline mono" style={{ color: "var(--text-muted)" }}>
            {logDir ? `归档目录 ${logDir}` : "本地 SQLite FTS5 审计库"}
          </span>
        </div>
      </div>
    </section>
  );
}
