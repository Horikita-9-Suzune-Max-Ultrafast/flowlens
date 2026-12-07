import { useMemo } from "react";
import type { SemanticCategory, TimelineBucket } from "../types/flowlens";
import { categoryLabel, formatRate } from "../utils/format";

interface SwimlaneEcgLensProps {
  buckets: TimelineBucket[];
}

const LANE_CATEGORIES: { id: SemanticCategory; color: string }[] = [
  { id: "devAndAi", color: "var(--flow-rx-shift)" },
  { id: "softwareUpdate", color: "var(--flow-rx-base)" },
  { id: "mediaStreaming", color: "var(--flow-overlap)" },
  { id: "messagingSocial", color: "var(--flow-direct)" },
  { id: "webBrowsing", color: "var(--flow-rx-shift)" },
  { id: "systemTelemetry", color: "var(--flow-local)" },
  { id: "adsAndTrackers", color: "var(--flow-tx-base)" },
  { id: "unknownOutbound", color: "var(--flow-reject)" },
];

export function SwimlaneEcgLens({ buckets }: SwimlaneEcgLensProps) {
  const lanes = useMemo(() => {
    return LANE_CATEGORIES.map((lane) => {
      const series = buckets.map((b) => b.byCategory[lane.id] ?? 0);
      const peak = Math.max(1024, ...series);
      const latest = series[series.length - 1] ?? 0;
      const avg =
        series.length > 0
          ? series.reduce((acc, v) => acc + v, 0) / series.length
          : 0;
      return { ...lane, series, peak, latest, avg };
    }).sort((a, b) => b.peak - a.peak);
  }, [buckets]);

  const topApps = useMemo(() => {
    const totals = new Map<string, number>();
    for (const b of buckets.slice(-40)) {
      for (const [app, val] of Object.entries(b.byApp)) {
        totals.set(app, (totals.get(app) ?? 0) + val);
      }
    }
    const list = Array.from(totals.entries())
      .map(([name, sum]) => ({ name, avgBps: sum / Math.max(1, Math.min(40, buckets.length)) }))
      .sort((a, b) => b.avgBps - a.avgBps)
      .slice(0, 8);
    const maxAvg = Math.max(1, ...list.map((i) => i.avgBps));
    return { list, maxAvg };
  }, [buckets]);

  return (
    <section
      aria-label="时空泳道心电图"
      style={{
        flex: 1,
        minHeight: 0,
        overflowY: "auto",
        padding: "14px 16px",
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) 290px",
        gap: 14,
        alignItems: "start",
      }}
    >
      {/* Left: Category Swimlanes */}
      <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between" }}>
          <h1 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>语义分类带宽泳道</h1>
          <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
            最近 {buckets.length} 帧连续心电曲线
          </span>
        </div>

        <div
          className="surface-panel"
          style={{
            borderRadius: "var(--radius-outer)",
            overflow: "hidden",
          }}
        >
          {lanes.map((lane) => {
            const w = 640;
            const h = 44;
            const step = w / Math.max(1, lane.series.length - 1);
            const pts = lane.series.map((val, i) => {
              const x = i * step;
              const y = h - (val / lane.peak) * (h - 8) - 3;
              return `${x.toFixed(1)},${y.toFixed(1)}`;
            });
            const area =
              pts.length > 1 ? `M 0,${h} L ${pts.join(" L ")} L ${w},${h} Z` : "";
            const line = pts.length > 1 ? `M ${pts.join(" L ")}` : "";

            return (
              <div
                key={lane.id}
                style={{
                  display: "grid",
                  gridTemplateColumns: "140px minmax(0, 1fr) 118px",
                  alignItems: "center",
                  gap: 12,
                  padding: "10px 14px",
                  borderBottom: "1px solid var(--border-subtle)",
                }}
              >
                <div>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>
                    {categoryLabel(lane.id)}
                  </div>
                  <div className="tabular" style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    峰值 {formatRate(lane.peak)}
                  </div>
                </div>

                <svg
                  viewBox={`0 0 ${w} ${h}`}
                  preserveAspectRatio="none"
                  style={{ width: "100%", height: 42, display: "block" }}
                >
                  {area && <path d={area} fill={lane.color} fillOpacity="0.14" />}
                  {line && (
                    <path
                      d={line}
                      fill="none"
                      stroke={lane.color}
                      strokeWidth="1.8"
                    />
                  )}
                </svg>

                <div className="tabular" style={{ textAlign: "right" }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{formatRate(lane.latest)}</div>
                  <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                    均值 {formatRate(lane.avg)}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Right: Top Active Apps Ranking */}
      <div
        className="surface-panel"
        style={{
          borderRadius: "var(--radius-outer)",
          padding: 14,
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
      >
        <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>近期带宽占比排行</h2>
        {topApps.list.length === 0 ? (
          <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>暂无统计数据</div>
        ) : (
          topApps.list.map((app) => (
            <div key={app.name} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <div
                className="tabular"
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  fontSize: 12.5,
                  gap: 8,
                }}
              >
                <span
                  style={{
                    fontWeight: 500,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {app.name}
                </span>
                <span style={{ color: "var(--text-secondary)", flexShrink: 0 }}>
                  {formatRate(app.avgBps)}
                </span>
              </div>
              <div
                style={{
                  height: 4,
                  borderRadius: 2,
                  background: "var(--bg-input)",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    width: app.avgBps > 0 ? `${Math.max(3, (app.avgBps / topApps.maxAvg) * 100)}%` : "0%",
                    height: "100%",
                    background: "var(--flow-rx-shift)",
                  }}
                />
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
