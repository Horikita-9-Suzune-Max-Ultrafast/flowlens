import { useMemo, useRef } from "react";
import type { SemanticCategory, TimelineBucket } from "../types/flowlens";
import {
  monotoneCubicSvgPaths,
  smoothSeries,
  updateDampedPeak,
  type EcgSmoothingMode,
  type MotionMode,
  type Point2D,
  type RateUnit,
} from "../utils/ecgMath";
import { categoryLabel, formatRate } from "../utils/format";

export interface SwimlaneEcgLensProps {
  buckets: TimelineBucket[];
  theme?: "light" | "dark";
  rateUnit?: RateUnit;
  ecgSmoothing?: EcgSmoothingMode;
  motionMode?: MotionMode;
}

interface LaneSpec {
  id: SemanticCategory;
  lightColor: string;
  darkColor: string;
}

// Fixed semantic priority order so swimlane rows stay calm and scannable
// instead of violently re-sorting every 500ms on minor bandwidth fluctuations.
const LANE_CATEGORIES: LaneSpec[] = [
  { id: "devAndAi", lightColor: "#2563EB", darkColor: "#38BDF8" },
  { id: "mediaStreaming", lightColor: "#7C3AED", darkColor: "#A78BFA" },
  { id: "webBrowsing", lightColor: "#0284C7", darkColor: "#22D3EE" },
  { id: "softwareUpdate", lightColor: "#0D9488", darkColor: "#2DD4BF" },
  { id: "messagingSocial", lightColor: "#059669", darkColor: "#34D399" },
  { id: "systemTelemetry", lightColor: "#64748B", darkColor: "#94A3B8" },
  { id: "adsAndTrackers", lightColor: "#EA580C", darkColor: "#FB923C" },
  { id: "unknownOutbound", lightColor: "#E11D48", darkColor: "#FB7185" },
];

const SVG_W = 640;
const SVG_H = 44;
const PAD_TOP = 6;
const PAD_BOTTOM = 4;
const MIN_LANE_PEAK = 1024;

export function SwimlaneEcgLens({
  buckets,
  theme = "light",
  rateUnit = "bytes",
  ecgSmoothing = "balanced",
  motionMode = "smooth",
}: SwimlaneEcgLensProps) {
  const dampedPeaksRef = useRef<Record<string, number>>({});
  const lastUpdateMsRef = useRef<number>(0);

  const isDark = theme === "dark";

  const lanes = useMemo(() => {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const dt =
      lastUpdateMsRef.current > 0
        ? Math.min(3.0, Math.max(0.15, (now - lastUpdateMsRef.current) / 1000))
        : 0.5;
    lastUpdateMsRef.current = now;

    const baselineY = SVG_H - PAD_BOTTOM;
    const plotH = SVG_H - PAD_TOP - PAD_BOTTOM;

    return LANE_CATEGORIES.map((lane) => {
      const rawSeries = buckets.map((b) => b.byCategory[lane.id] ?? 0);
      const smoothed = smoothSeries(rawSeries, ecgSmoothing);

      let rawPeak = 0;
      let sum = 0;
      for (let i = 0; i < smoothed.length; i++) {
        const v = smoothed[i];
        if (v > rawPeak) rawPeak = v;
        sum += v;
      }

      const targetPeak = Math.max(MIN_LANE_PEAK, rawPeak * 1.12);
      const prevPeak = dampedPeaksRef.current[lane.id] ?? 0;
      const dampedPeak =
        motionMode === "minimal"
          ? targetPeak
          : updateDampedPeak(prevPeak, targetPeak, dt, {
              attackSec: 0.22,
              releaseSec: 2.4,
              minPeak: MIN_LANE_PEAK,
            });
      dampedPeaksRef.current[lane.id] = dampedPeak;

      const latest = rawSeries.length > 0 ? rawSeries[rawSeries.length - 1] : 0;
      const avg = rawSeries.length > 0 ? sum / rawSeries.length : 0;
      const hasActivity = rawPeak > 64 || latest > 0;

      const step = SVG_W / Math.max(1, smoothed.length - 1);
      const pts: Point2D[] = smoothed.map((val, i) => {
        const norm = Math.min(1, Math.max(0, val / dampedPeak));
        return {
          x: i * step,
          y: baselineY - norm * plotH,
        };
      });

      const { linePath, areaPath } = monotoneCubicSvgPaths(pts, baselineY);
      const color = isDark ? lane.darkColor : lane.lightColor;

      return {
        ...lane,
        color,
        linePath,
        areaPath,
        dampedPeak,
        rawPeak,
        latest,
        avg,
        hasActivity,
      };
    });
  }, [buckets, ecgSmoothing, isDark, motionMode]);

  const topApps = useMemo(() => {
    const windowBuckets = buckets.slice(-40);
    const totals = new Map<string, number>();
    for (const b of windowBuckets) {
      for (const [app, val] of Object.entries(b.byApp)) {
        totals.set(app, (totals.get(app) ?? 0) + val);
      }
    }
    const denom = Math.max(1, windowBuckets.length);
    const list = Array.from(totals.entries())
      .map(([name, sum]) => ({ name, avgBps: sum / denom }))
      .sort((a, b) => b.avgBps - a.avgBps)
      .slice(0, 8);
    const maxAvg = Math.max(1, ...list.map((i) => i.avgBps));
    return { list, maxAvg };
  }, [buckets]);

  const activeLaneCount = lanes.filter((l) => l.hasActivity).length;

  return (
    <section
      aria-label="时空泳道心电图"
      className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_290px]"
      style={{
        flex: 1,
        minHeight: 0,
        overflowY: "auto",
        padding: "14px 16px",
        gap: 14,
        alignItems: "start",
      }}
    >
      {/* Left: Category Swimlanes */}
      <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
        <div
          style={{
            display: "flex",
            alignItems: "baseline",
            justifyContent: "space-between",
            gap: 10,
            flexWrap: "wrap",
          }}
        >
          <h1 style={{ margin: 0, fontSize: 15, fontWeight: 600, letterSpacing: "-0.015em" }}>
            语义分类带宽泳道
          </h1>
          <div
            className="tabular"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 12,
              fontSize: 12,
              color: "var(--text-secondary)",
            }}
          >
            <span>
              {activeLaneCount}/{lanes.length} 条活跃泳道
            </span>
            <span>最近 {buckets.length} 帧平滑曲线</span>
          </div>
        </div>

        <div
          className="surface-panel"
          style={{
            borderRadius: "var(--radius-outer)",
            overflow: "hidden",
          }}
        >
          {lanes.map((lane, idx) => {
            const gradId = `fl-swimlane-grad-${lane.id}`;
            const isLast = idx === lanes.length - 1;

            return (
              <div
                key={lane.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[142px_minmax(0,1fr)_118px]"
                style={{
                  alignItems: "center",
                  columnGap: 12,
                  rowGap: 6,
                  padding: "10px 14px",
                  borderBottom: isLast ? "none" : "1px solid var(--border-subtle)",
                  borderLeft: `3px solid ${lane.hasActivity ? lane.color : "transparent"}`,
                  background: lane.hasActivity
                    ? isDark
                      ? "rgba(255, 255, 255, 0.012)"
                      : "rgba(37, 99, 235, 0.014)"
                    : "transparent",
                  opacity: lane.hasActivity ? 1 : 0.62,
                  transition:
                    motionMode === "minimal"
                      ? "none"
                      : "opacity 200ms var(--ease-out), border-color 200ms ease",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: 600,
                      color: lane.hasActivity ? "var(--text-primary)" : "var(--text-secondary)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {categoryLabel(lane.id)}
                  </div>
                  <div className="tabular" style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    峰值 {formatRate(Math.max(lane.rawPeak, lane.latest), rateUnit)}
                  </div>
                </div>

                <div
                  className="col-span-2 sm:col-span-1 order-3 sm:order-2"
                  style={{
                    minWidth: 0,
                    height: 44,
                    borderRadius: 6,
                    background: isDark ? "rgba(13, 16, 23, 0.6)" : "#F8FAFC",
                    border: isDark
                      ? "1px solid rgba(226, 232, 240, 0.05)"
                      : "1px solid rgba(15, 23, 42, 0.05)",
                    overflow: "hidden",
                  }}
                >
                  <svg
                    viewBox={`0 0 ${SVG_W} ${SVG_H}`}
                    preserveAspectRatio="none"
                    style={{ width: "100%", height: "100%", display: "block" }}
                    aria-hidden="true"
                  >
                    <defs>
                      <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                        <stop
                          offset="0%"
                          stopColor={lane.color}
                          stopOpacity={isDark ? 0.28 : 0.2}
                        />
                        <stop
                          offset="100%"
                          stopColor={lane.color}
                          stopOpacity={isDark ? 0.02 : 0.01}
                        />
                      </linearGradient>
                    </defs>

                    {/* Faint mid hairline reference */}
                    <line
                      x1={0}
                      y1={SVG_H * 0.52}
                      x2={SVG_W}
                      y2={SVG_H * 0.52}
                      stroke={isDark ? "rgba(226, 232, 240, 0.06)" : "rgba(15, 23, 42, 0.05)"}
                      strokeWidth={1}
                      vectorEffect="non-scaling-stroke"
                    />

                    {lane.areaPath && lane.hasActivity && (
                      <path d={lane.areaPath} fill={`url(#${gradId})`} />
                    )}
                    {lane.linePath && (
                      <path
                        d={lane.linePath}
                        fill="none"
                        stroke={lane.color}
                        strokeWidth={lane.hasActivity ? 1.8 : 1.1}
                        strokeOpacity={lane.hasActivity ? 0.95 : 0.35}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                  </svg>
                </div>

                <div
                  className="tabular order-2 sm:order-3"
                  style={{ textAlign: "right", flexShrink: 0 }}
                >
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: 600,
                      color: lane.latest > 0 ? "var(--text-primary)" : "var(--text-muted)",
                    }}
                  >
                    {formatRate(lane.latest, rateUnit)}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    均值 {formatRate(lane.avg, rateUnit)}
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
          minWidth: 0,
        }}
      >
        <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>近期带宽占比排行</h2>
        {topApps.list.length === 0 ? (
          <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>暂无统计数据</div>
        ) : (
          topApps.list.map((app) => {
            const pct =
              app.avgBps > 0 ? Math.max(3, Math.min(100, (app.avgBps / topApps.maxAvg) * 100)) : 0;
            return (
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
                    {formatRate(app.avgBps, rateUnit)}
                  </span>
                </div>
                <div
                  style={{
                    height: 5,
                    borderRadius: 3,
                    background: isDark ? "var(--bg-input)" : "#EEF2F7",
                    overflow: "hidden",
                  }}
                >
                  <div
                    className="fl-bar-smooth"
                    style={{
                      width: `${pct.toFixed(1)}%`,
                      height: "100%",
                      borderRadius: 3,
                      background: isDark
                        ? "linear-gradient(90deg, #38BDF8, #22D3EE)"
                        : "linear-gradient(90deg, #2563EB, #0EA5E9)",
                      transition:
                        motionMode === "minimal" ? "none" : "width 280ms var(--ease-out)",
                    }}
                  />
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
