import { ChevronDown, ChevronUp, Pause, Play } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { RateUnit, TrafficLogEntry } from "../types/flowlens";
import {
  collapseLogRows,
  type CollapsedLogRow,
  formatBytes,
  formatClock,
  formatRate,
  policyLabel,
} from "../utils/format";

interface LiveLogDockProps {
  logs: TrafficLogEntry[];
  rateUnit?: RateUnit;
  filterProcess?: string | null;
  onClearFilter: () => void;
  onSelectLog: (entry: TrafficLogEntry) => void;
  onOpenFullLogCenter: () => void;
}

export function LiveLogDock({
  logs,
  rateUnit = "bytes",
  filterProcess,
  onClearFilter,
  onSelectLog,
  onOpenFullLogCenter,
}: LiveLogDockProps) {
  const [expanded, setExpanded] = useState(false);
  const [paused, setPaused] = useState(false);
  const [frozenRows, setFrozenRows] = useState<CollapsedLogRow[]>([]);

  const visibleRows = useMemo(() => {
    const filtered = filterProcess
      ? logs.filter(
          (l) =>
            l.process.name.toLowerCase() === filterProcess.toLowerCase() ||
            l.process.displayName.toLowerCase() === filterProcess.toLowerCase()
        )
      : logs;
    return collapseLogRows(filtered.slice(0, 40), true).slice(0, 14);
  }, [logs, filterProcess]);

  const latestRowsRef = useRef<CollapsedLogRow[]>(visibleRows);
  latestRowsRef.current = visibleRows;

  const handleTogglePause = () => {
    setPaused((prev) => {
      if (!prev) {
        setFrozenRows(latestRowsRef.current);
      }
      return !prev;
    });
  };

  const rows = paused ? frozenRows : visibleRows;
  const newest = rows[0]?.latest;

  return (
    <section
      aria-label="底部联动实时日志抽屉"
      style={{
        flexShrink: 0,
        borderTop: "1px solid var(--border-subtle)",
        background: "var(--bg-surface)",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {/* Compact 34px bar */}
      <div
        style={{
          height: 34,
          padding: "0 14px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          minWidth: 0,
        }}
      >
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            background: "transparent",
            border: "none",
            padding: 0,
            color: "var(--text-primary)",
            fontSize: 12.5,
            fontWeight: 600,
            cursor: "pointer",
            flexShrink: 0,
          }}
        >
          {expanded ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          实时流向日志
          {filterProcess && (
            <span style={{ color: "var(--flow-rx-shift)", fontWeight: 500 }}>
              已联动筛选 {filterProcess}
            </span>
          )}
        </button>

        {!expanded && newest && (
          <div
            className="hidden md:flex"
            style={{
              flex: 1,
              minWidth: 0,
              alignItems: "center",
              gap: 10,
              fontSize: 12,
              color: "var(--text-secondary)",
              overflow: "hidden",
              whiteSpace: "nowrap",
              textOverflow: "ellipsis",
            }}
          >
            <span className="tabular">{formatClock(newest.timestampMs)}</span>
            <span style={{ color: policyLabel(newest.policyAction, newest.proxyNode).colorVar, fontWeight: 600 }}>
              {policyLabel(newest.policyAction, newest.proxyNode).title}
            </span>
            <span className="mono">{newest.process.name}</span>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
              {newest.remoteHost}:{newest.remotePort} — {newest.serviceName}
            </span>
          </div>
        )}

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
          {filterProcess && (
            <button
              type="button"
              onClick={onClearFilter}
              style={{
                background: "transparent",
                border: "none",
                color: "var(--text-secondary)",
                fontSize: 12,
                cursor: "pointer",
              }}
            >
              取消联动
            </button>
          )}
          {expanded && (
            <button
              type="button"
              className="fl-btn"
              style={{ height: 24, fontSize: 12, padding: "0 8px" }}
              onClick={handleTogglePause}
            >
              {paused ? <Play size={12} /> : <Pause size={12} />}
              {paused ? "继续" : "暂停"}
            </button>
          )}
          <button
            type="button"
            onClick={onOpenFullLogCenter}
            style={{
              background: "transparent",
              border: "none",
              color: "var(--flow-rx-base)",
              fontSize: 12,
              fontWeight: 500,
              cursor: "pointer",
            }}
          >
            展开完整日志中心
          </button>
        </div>
      </div>

      {/* Gentle Animated Expand/Collapse Container */}
      <div
        className="fl-dock-body"
        style={{
          maxHeight: expanded ? 196 : 0,
          opacity: expanded ? 1 : 0,
          borderTop: expanded ? "1px solid var(--border-subtle)" : "none",
          background: "var(--bg-canvas)",
        }}
        aria-hidden={!expanded}
      >
        <div style={{ height: 196, overflowY: "auto", overflowX: "auto" }}>
          {rows.map((row) => {
            const e = row.latest;
            const pol = policyLabel(e.policyAction, e.proxyNode);
            const liveBps = e.rxBps + e.txBps;
            return (
              <div
                key={row.key}
                className="fl-row-hover"
                onClick={() => onSelectLog(e)}
                style={{
                  display: "grid",
                  gridTemplateColumns: "92px 116px 175px minmax(180px, 1fr) 156px",
                  alignItems: "center",
                  gap: 10,
                  padding: "6px 14px",
                  borderBottom: "1px solid var(--border-subtle)",
                  cursor: "pointer",
                  fontSize: 12.5,
                }}
              >
                <span className="tabular" style={{ color: "var(--text-muted)" }}>
                  {formatClock(e.timestampMs)}
                  {row.count > 1 && (
                    <span style={{ marginLeft: 6, color: "var(--text-primary)", fontWeight: 600 }}>
                      ×{row.count}
                    </span>
                  )}
                </span>
                <span
                  style={{
                    color: pol.colorVar,
                    fontWeight: 600,
                    borderLeft: `2px solid ${pol.colorVar}`,
                    paddingLeft: 8,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {pol.title} {pol.sub}
                </span>
                <span
                  className="mono"
                  style={{
                    color: "var(--text-primary)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {e.process.name}
                </span>
                <span
                  style={{
                    color: "var(--text-secondary)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  <strong style={{ color: "var(--text-primary)", fontWeight: 500 }}>
                    {e.remoteHost}:{e.remotePort}
                  </strong>{" "}
                  {e.serviceName}
                </span>
                <span
                  className="tabular"
                  style={{ textAlign: "right", color: "var(--text-secondary)" }}
                  title={`累计 ↓ ${formatBytes(row.totalRxBytes)} / ↑ ${formatBytes(row.totalTxBytes)}`}
                >
                  {liveBps > 0
                    ? formatRate(liveBps, rateUnit)
                    : `↓ ${formatBytes(row.totalRxBytes)} ↑ ${formatBytes(row.totalTxBytes)}`}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
