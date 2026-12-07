import { useMemo, useRef, useState } from "react";
import type { TimelineBucket } from "../types/flowlens";
import { formatClock, formatRate } from "../utils/format";

interface TimelineScrubberProps {
  buckets: TimelineBucket[];
  selectedIndex: number | null;
  onSelectIndex: (idx: number | null) => void;
}

export function TimelineScrubber({
  buckets,
  selectedIndex,
  onSelectIndex,
}: TimelineScrubberProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const width = 960;
  const height = 50;

  const { rxPath, txPath, maxVal, anomalyTicks } = useMemo(() => {
    if (buckets.length < 2) {
      return { rxPath: "", txPath: "", maxVal: 1, anomalyTicks: [] as number[] };
    }
    const peak = Math.max(
      1024,
      ...buckets.map((b) => Math.max(b.rxBps, b.txBps))
    );
    const step = width / Math.max(1, buckets.length - 1);

    const rxPts: string[] = [];
    const txPts: string[] = [];
    const ticks: number[] = [];

    buckets.forEach((b, i) => {
      const x = i * step;
      const yRx = height - (b.rxBps / peak) * (height - 6) - 2;
      const yTx = height - (b.txBps / peak) * (height - 6) - 2;
      rxPts.push(`${x.toFixed(1)},${yRx.toFixed(1)}`);
      txPts.push(`${x.toFixed(1)},${yTx.toFixed(1)}`);
      if (b.anomalyCount > 0) {
        ticks.push(x);
      }
    });

    const rxArea = `M 0,${height} L ${rxPts.join(" L ")} L ${width},${height} Z`;
    const txLine = `M ${txPts.join(" L ")}`;
    return { rxPath: rxArea, txPath: txLine, maxVal: peak, anomalyTicks: ticks };
  }, [buckets]);

  const pickIndexFromClientX = (clientX: number) => {
    const svg = svgRef.current;
    if (!svg || buckets.length === 0) return;
    const rect = svg.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const idx = Math.round(ratio * (buckets.length - 1));
    onSelectIndex(idx);
  };

  const activeBucket =
    selectedIndex !== null && buckets[selectedIndex]
      ? buckets[selectedIndex]
      : buckets[buckets.length - 1];

  return (
    <div
      style={{
        height: 68,
        flexShrink: 0,
        padding: "6px 16px",
        borderBottom: "1px solid var(--border-subtle)",
        background: "var(--bg-surface)",
        display: "flex",
        alignItems: "center",
        gap: 14,
      }}
    >
      <div style={{ width: 126, flexShrink: 0 }}>
        <div style={{ fontSize: 12, color: "var(--text-secondary)", fontWeight: 500 }}>
          {selectedIndex !== null ? "历史定格时刻" : "实时带宽心电"}
        </div>
        <div
          className="tabular"
          style={{ fontSize: 12.5, color: "var(--text-primary)", marginTop: 2 }}
        >
          {activeBucket ? formatClock(activeBucket.timestampMs) : "--:--:--"}
        </div>
      </div>

      <div style={{ flex: 1, minWidth: 0, height: 50, position: "relative" }}>
        <svg
          ref={svgRef}
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          style={{
            width: "100%",
            height: "100%",
            display: "block",
            cursor: "ew-resize",
            borderRadius: 6,
            background: "var(--bg-input)",
            border: "1px solid var(--border-subtle)",
          }}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            setDragging(true);
            pickIndexFromClientX(e.clientX);
          }}
          onPointerMove={(e) => {
            if (dragging) pickIndexFromClientX(e.clientX);
          }}
          onPointerUp={(e) => {
            if (dragging) {
              e.currentTarget.releasePointerCapture(e.pointerId);
              setDragging(false);
            }
          }}
        >
          <defs>
            <linearGradient id="fl-rx-wave" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--flow-rx-shift)" stopOpacity="0.42" />
              <stop offset="100%" stopColor="var(--flow-rx-base)" stopOpacity="0.03" />
            </linearGradient>
          </defs>
          {rxPath && <path d={rxPath} fill="url(#fl-rx-wave)" />}
          {txPath && (
            <path
              d={txPath}
              fill="none"
              stroke="var(--flow-tx-base)"
              strokeWidth="1.6"
              opacity="0.9"
            />
          )}
          {anomalyTicks.map((x, idx) => (
            <line
              key={idx}
              x1={x}
              x2={x}
              y1={0}
              y2={5}
              stroke="var(--flow-reject)"
              strokeWidth="2"
            />
          ))}
          {selectedIndex !== null && buckets.length > 1 && (
            <line
              x1={(selectedIndex / (buckets.length - 1)) * width}
              x2={(selectedIndex / (buckets.length - 1)) * width}
              y1={0}
              y2={height}
              stroke="var(--text-primary)"
              strokeWidth="1.5"
            />
          )}
        </svg>
      </div>

      <div
        className="tabular hidden sm:flex"
        style={{
          flexDirection: "column",
          alignItems: "flex-end",
          width: 112,
          flexShrink: 0,
          fontSize: 12,
          color: "var(--text-secondary)",
        }}
      >
        <span>峰值 {formatRate(maxVal)}</span>
        {selectedIndex !== null ? (
          <button
            type="button"
            onClick={() => onSelectIndex(null)}
            style={{
              marginTop: 2,
              background: "transparent",
              border: "none",
              padding: 0,
              color: "var(--flow-rx-shift)",
              cursor: "pointer",
              fontSize: 12,
              fontWeight: 600,
            }}
          >
            恢复实时跟随
          </button>
        ) : (
          <span>拖动可回溯尖峰</span>
        )}
      </div>
    </div>
  );
}
