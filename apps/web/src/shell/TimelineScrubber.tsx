import { useCallback, useEffect, useRef, useState } from "react";
import type { TimelineBucket } from "../types/flowlens";
import {
  collapseAnomalyMarkers,
  smoothSeries,
  traceMonotoneCubicCanvas,
  updateDampedPeak,
  type EcgSmoothingMode,
  type MotionMode,
  type Point2D,
  type RateUnit,
} from "../utils/ecgMath";
import { formatClock, formatRate } from "../utils/format";

export interface TimelineScrubberProps {
  buckets: TimelineBucket[];
  selectedIndex: number | null;
  onSelectIndex: (idx: number | null) => void;
  theme?: "light" | "dark";
  rateUnit?: RateUnit;
  ecgSmoothing?: EcgSmoothingMode;
  motionMode?: MotionMode;
}

const SLIDE_DURATION_MS = 320;
const PEAK_HEADROOM = 1.12;
const MIN_PEAK_BPS = 1024;

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

export function TimelineScrubber({
  buckets,
  selectedIndex,
  onSelectIndex,
  theme = "light",
  rateUnit = "bytes",
  ecgSmoothing = "balanced",
  motionMode = "smooth",
}: TimelineScrubberProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [dragging, setDragging] = useState(false);
  const [hoverState, setHoverState] = useState<{ index: number; ratioX: number } | null>(null);
  const [displayPeak, setDisplayPeak] = useState<number>(MIN_PEAK_BPS);

  // Refs for zero-reset high-DPI Canvas rendering
  const bucketsRef = useRef<TimelineBucket[]>(buckets);
  const selectedIndexRef = useRef<number | null>(selectedIndex);
  const hoverIndexRef = useRef<number | null>(null);
  const themeRef = useRef<"light" | "dark">(theme);
  const smoothingRef = useRef<EcgSmoothingMode>(ecgSmoothing);
  const motionModeRef = useRef<MotionMode>(motionMode);
  const sizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 50 });

  // Animation state refs
  const dampedPeakRef = useRef<number>(MIN_PEAK_BPS);
  const targetPeakRef = useRef<number>(MIN_PEAK_BPS);
  const lastPeakUiUpdateRef = useRef<number>(0);
  const rafIdRef = useRef<number>(0);
  const lastFrameTsRef = useRef<number>(0);
  const reducedMotionRef = useRef<boolean>(false);

  // Live horizontal slide transition state when ring buffer shifts
  const prevMetaRef = useRef<{
    len: number;
    firstTs: number;
    lastTs: number;
    firstBucket: TimelineBucket | null;
  }>({ len: 0, firstTs: 0, lastTs: 0, firstBucket: null });
  const droppedBucketRef = useRef<TimelineBucket | null>(null);
  const slideStartMsRef = useRef<number>(0);
  const slidingRef = useRef<boolean>(false);

  const drawCanvas = useCallback((now: number, forceStatic: boolean): boolean => {
    const canvas = canvasRef.current;
    const { width, height } = sizeRef.current;
    if (!canvas || width < 4 || height < 4) return false;

    const ctx = canvas.getContext("2d");
    if (!ctx) return false;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.max(1, Math.round(width * dpr));
    const targetH = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const dt =
      lastFrameTsRef.current > 0
        ? Math.min(0.05, Math.max(0.001, (now - lastFrameTsRef.current) / 1000))
        : 0.016;
    lastFrameTsRef.current = now;

    const curBuckets = bucketsRef.current;
    const isDark = themeRef.current === "dark";
    const smoothing = smoothingRef.current;
    const isMinimal = forceStatic || motionModeRef.current === "minimal" || reducedMotionRef.current;

    // Update damped peak envelope
    const targetPeak = targetPeakRef.current;
    if (isMinimal) {
      dampedPeakRef.current = targetPeak;
      slidingRef.current = false;
      droppedBucketRef.current = null;
    } else {
      dampedPeakRef.current = updateDampedPeak(dampedPeakRef.current, targetPeak, dt, {
        attackSec: 0.18,
        releaseSec: 2.2,
        minPeak: MIN_PEAK_BPS,
      });
    }

    const peakScale = Math.max(MIN_PEAK_BPS, dampedPeakRef.current);

    // Gently sync displayed peak readout without causing 60fps React renders
    if (now - lastPeakUiUpdateRef.current > 240 || isMinimal) {
      lastPeakUiUpdateRef.current = now;
      setDisplayPeak((prev) =>
        Math.abs(prev - peakScale) / Math.max(1, prev) > 0.025 ? peakScale : prev
      );
    }

    // Compute horizontal slide progress
    let easedSlide = 1;
    if (slidingRef.current && !isMinimal && selectedIndexRef.current === null) {
      const elapsed = now - slideStartMsRef.current;
      if (elapsed >= SLIDE_DURATION_MS) {
        slidingRef.current = false;
        droppedBucketRef.current = null;
        easedSlide = 1;
      } else {
        easedSlide = easeOutCubic(Math.max(0, elapsed / SLIDE_DURATION_MS));
      }
    } else {
      slidingRef.current = false;
      droppedBucketRef.current = null;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const padTop = 7;
    const padBottom = 3;
    const plotH = Math.max(8, height - padTop - padBottom);
    const baselineY = height - padBottom;

    // 2 ultra-faint horizontal hairline reference rules (peak & mid)
    ctx.save();
    ctx.strokeStyle = isDark ? "rgba(226, 232, 240, 0.06)" : "rgba(15, 23, 42, 0.055)";
    ctx.lineWidth = 1;
    const rulePeakY = Math.round(padTop + plotH * 0.12) + 0.5;
    const ruleMidY = Math.round(padTop + plotH * 0.56) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, rulePeakY);
    ctx.lineTo(width, rulePeakY);
    ctx.moveTo(0, ruleMidY);
    ctx.lineTo(width, ruleMidY);
    ctx.stroke();
    ctx.restore();

    const n = curBuckets.length;
    if (n >= 2) {
      const step = width / (n - 1);
      const useDropped = slidingRef.current && droppedBucketRef.current !== null;
      const sourceBuckets = useDropped
        ? [droppedBucketRef.current as TimelineBucket, ...curBuckets]
        : curBuckets;

      const rawRx = new Array<number>(sourceBuckets.length);
      const rawTx = new Array<number>(sourceBuckets.length);
      for (let i = 0; i < sourceBuckets.length; i++) {
        rawRx[i] = sourceBuckets[i].rxBps;
        rawTx[i] = sourceBuckets[i].txBps;
      }

      const smoothRx = smoothSeries(rawRx, smoothing);
      const smoothTx = smoothSeries(rawTx, smoothing);

      const rxPts: Point2D[] = new Array(sourceBuckets.length);
      const txPts: Point2D[] = new Array(sourceBuckets.length);
      const xShift = useDropped ? -easedSlide * step : 0;

      for (let i = 0; i < sourceBuckets.length; i++) {
        const x = i * step + xShift;
        const rxNorm = Math.min(1, Math.max(0, smoothRx[i] / peakScale));
        const txNorm = Math.min(1, Math.max(0, smoothTx[i] / peakScale));
        rxPts[i] = { x, y: baselineY - rxNorm * plotH };
        txPts[i] = { x, y: baselineY - txNorm * plotH };
      }

      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, width, height);
      ctx.clip();

      // 1. RX Download translucent area gradient fill
      if (traceMonotoneCubicCanvas(ctx, rxPts, baselineY)) {
        const rxFill = ctx.createLinearGradient(0, padTop, 0, baselineY);
        if (isDark) {
          rxFill.addColorStop(0, "rgba(56, 189, 248, 0.25)");
          rxFill.addColorStop(0.65, "rgba(37, 99, 235, 0.09)");
          rxFill.addColorStop(1, "rgba(37, 99, 235, 0.01)");
        } else {
          rxFill.addColorStop(0, "rgba(37, 99, 235, 0.16)");
          rxFill.addColorStop(0.65, "rgba(14, 165, 233, 0.06)");
          rxFill.addColorStop(1, "rgba(14, 165, 233, 0.01)");
        }
        ctx.fillStyle = rxFill;
        ctx.fill();
      }

      // 2. TX Upload subtle soft fill
      if (traceMonotoneCubicCanvas(ctx, txPts, baselineY)) {
        const txFill = ctx.createLinearGradient(0, padTop, 0, baselineY);
        if (isDark) {
          txFill.addColorStop(0, "rgba(251, 146, 60, 0.09)");
          txFill.addColorStop(1, "rgba(251, 146, 60, 0.005)");
        } else {
          txFill.addColorStop(0, "rgba(234, 88, 12, 0.06)");
          txFill.addColorStop(1, "rgba(249, 115, 22, 0.005)");
        }
        ctx.fillStyle = txFill;
        ctx.fill();
      }

      // 3. RX Download crisp 1.8px cobalt-teal stroke
      if (traceMonotoneCubicCanvas(ctx, rxPts)) {
        const rxStroke = ctx.createLinearGradient(0, 0, width, 0);
        if (isDark) {
          rxStroke.addColorStop(0, "#38BDF8");
          rxStroke.addColorStop(1, "#22D3EE");
        } else {
          rxStroke.addColorStop(0, "#2563EB");
          rxStroke.addColorStop(1, "#0EA5E9");
        }
        ctx.strokeStyle = rxStroke;
        ctx.lineWidth = 1.8;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.stroke();
      }

      // 4. TX Upload crisp 1.6px warm coral-amber stroke
      if (traceMonotoneCubicCanvas(ctx, txPts)) {
        ctx.strokeStyle = isDark ? "#FB923C" : "#EA580C";
        ctx.lineWidth = 1.6;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.globalAlpha = 0.92;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      // 5. Subtle, calm isolated anomaly dots (min 18px spacing — NEVER a red barcode!)
      const rawAnomalies: { index: number; severity: number }[] = [];
      for (let i = 0; i < n; i++) {
        if (curBuckets[i].anomalyCount > 0) {
          rawAnomalies.push({ index: i, severity: curBuckets[i].anomalyCount });
        }
      }
      const markers = collapseAnomalyMarkers(rawAnomalies, n, width, 18);
      for (let i = 0; i < markers.length; i++) {
        const mx = markers[i].x + (useDropped ? (1 - easedSlide) * step : 0);
        const my = 4.5;
        // Soft translucent halo
        ctx.beginPath();
        ctx.arc(mx, my, 4, 0, Math.PI * 2);
        ctx.fillStyle = isDark ? "rgba(251, 113, 133, 0.22)" : "rgba(225, 29, 72, 0.14)";
        ctx.fill();
        // Crisp 2.2px core dot
        ctx.beginPath();
        ctx.arc(mx, my, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = isDark ? "#FB7185" : "#E11D48";
        ctx.fill();
      }

      // Helper to locate curve Y at exact bucket index
      const offsetIdx = useDropped ? 1 : 0;
      const drawIndicator = (idx: number, pinned: boolean) => {
        if (idx < 0 || idx >= n) return;
        const ptIdx = idx + offsetIdx;
        const rxPt = rxPts[ptIdx];
        const txPt = txPts[ptIdx];
        if (!rxPt || !txPt) return;

        const ix = Math.round(rxPt.x) + 0.5;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(ix, 0);
        ctx.lineTo(ix, height);
        ctx.strokeStyle = pinned
          ? isDark
            ? "rgba(241, 245, 249, 0.78)"
            : "rgba(15, 23, 42, 0.65)"
          : isDark
            ? "rgba(148, 163, 184, 0.36)"
            : "rgba(15, 23, 42, 0.22)";
        ctx.lineWidth = pinned ? 1.4 : 1;
        if (!pinned) ctx.setLineDash([2.5, 2.5]);
        ctx.stroke();
        ctx.restore();

        // Anchor dots on RX and TX curves
        const dotR = pinned ? 3.2 : 2.6;
        const ringColor = isDark ? "#0D1017" : "#FFFFFF";

        // RX dot
        ctx.beginPath();
        ctx.arc(rxPt.x, rxPt.y, dotR, 0, Math.PI * 2);
        ctx.fillStyle = isDark ? "#38BDF8" : "#2563EB";
        ctx.fill();
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = ringColor;
        ctx.stroke();

        // TX dot
        ctx.beginPath();
        ctx.arc(txPt.x, txPt.y, dotR - 0.3, 0, Math.PI * 2);
        ctx.fillStyle = isDark ? "#FB923C" : "#EA580C";
        ctx.fill();
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = ringColor;
        ctx.stroke();
      };

      const sel = selectedIndexRef.current;
      const hov = hoverIndexRef.current;
      if (hov !== null && hov !== sel) {
        drawIndicator(hov, false);
      }
      if (sel !== null) {
        drawIndicator(sel, true);
      }

      ctx.restore();
    }

    if (isMinimal) return false;

    const peakDeltaRatio = Math.abs(dampedPeakRef.current - targetPeak) / Math.max(1, targetPeak);
    return slidingRef.current || peakDeltaRatio > 0.0025;
  }, []);

  const kickAnimation = useCallback(
    (forceStatic = false) => {
      if (document.hidden) {
        if (rafIdRef.current) {
          cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = 0;
        }
        return;
      }

      const isMinimal =
        forceStatic || motionModeRef.current === "minimal" || reducedMotionRef.current;

      if (isMinimal) {
        if (rafIdRef.current) {
          cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = 0;
        }
        drawCanvas(performance.now(), true);
        return;
      }

      if (rafIdRef.current) return;

      lastFrameTsRef.current = performance.now();
      const step = (ts: number) => {
        if (document.hidden) {
          rafIdRef.current = 0;
          return;
        }
        const needsMore = drawCanvas(ts, false);
        if (needsMore) {
          rafIdRef.current = requestAnimationFrame(step);
        } else {
          rafIdRef.current = 0;
        }
      };
      rafIdRef.current = requestAnimationFrame(step);
    },
    [drawCanvas]
  );

  // Sync bucket data & detect ring-buffer shift for gentle leftward glide
  useEffect(() => {
    bucketsRef.current = buckets;

    // Calculate target peak from smoothed series so Y scale aligns cleanly with rendered curves
    if (buckets.length > 0) {
      const rawRx = buckets.map((b) => b.rxBps);
      const rawTx = buckets.map((b) => b.txBps);
      const sRx = smoothSeries(rawRx, ecgSmoothing);
      const sTx = smoothSeries(rawTx, ecgSmoothing);
      let maxBps = 0;
      for (let i = 0; i < buckets.length; i++) {
        if (sRx[i] > maxBps) maxBps = sRx[i];
        if (sTx[i] > maxBps) maxBps = sTx[i];
      }
      targetPeakRef.current = Math.max(MIN_PEAK_BPS, maxBps * PEAK_HEADROOM);
    } else {
      targetPeakRef.current = MIN_PEAK_BPS;
    }

    const prev = prevMetaRef.current;
    const len = buckets.length;
    const firstTs = len > 0 ? buckets[0].timestampMs : 0;
    const lastTs = len > 0 ? buckets[len - 1].timestampMs : 0;

    if (
      prev.len >= 2 &&
      len === prev.len &&
      firstTs > prev.firstTs &&
      lastTs > prev.lastTs &&
      selectedIndexRef.current === null &&
      motionModeRef.current === "smooth" &&
      !reducedMotionRef.current &&
      !document.hidden
    ) {
      droppedBucketRef.current = prev.firstBucket;
      slideStartMsRef.current = performance.now();
      slidingRef.current = true;
    }

    prevMetaRef.current = {
      len,
      firstTs,
      lastTs,
      firstBucket: len > 0 ? buckets[0] : null,
    };

    kickAnimation();
  }, [buckets, ecgSmoothing, kickAnimation]);

  // Sync non-bucket props
  useEffect(() => {
    selectedIndexRef.current = selectedIndex;
    if (selectedIndex !== null) {
      slidingRef.current = false;
      droppedBucketRef.current = null;
    }
    kickAnimation();
  }, [selectedIndex, kickAnimation]);

  useEffect(() => {
    themeRef.current = theme;
    smoothingRef.current = ecgSmoothing;
    motionModeRef.current = motionMode;
    kickAnimation();
  }, [theme, ecgSmoothing, motionMode, kickAnimation]);

  useEffect(() => {
    hoverIndexRef.current = hoverState ? hoverState.index : null;
    kickAnimation();
  }, [hoverState, kickAnimation]);

  // Lifecycle: ResizeObserver, visibilitychange pause, prefers-reduced-motion listener
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotionRef.current = mq.matches;

    const handleMqChange = (e: MediaQueryListEvent) => {
      reducedMotionRef.current = e.matches;
      kickAnimation(e.matches);
    };

    const handleVisibility = () => {
      if (document.hidden) {
        if (rafIdRef.current) {
          cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = 0;
        }
      } else {
        lastFrameTsRef.current = performance.now();
        kickAnimation();
      }
    };

    const rect = stage.getBoundingClientRect();
    sizeRef.current = { width: rect.width, height: rect.height };
    kickAnimation();

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const cr = entry.contentRect;
        if (cr.width > 0 && cr.height > 0) {
          sizeRef.current = { width: cr.width, height: cr.height };
          drawCanvas(performance.now(), motionModeRef.current === "minimal" || reducedMotionRef.current);
        }
      }
    });
    ro.observe(stage);

    mq.addEventListener("change", handleMqChange);
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      ro.disconnect();
      mq.removeEventListener("change", handleMqChange);
      document.removeEventListener("visibilitychange", handleVisibility);
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
    };
  }, [drawCanvas, kickAnimation]);

  const indexFromClientX = (clientX: number): { index: number; ratioX: number } | null => {
    const stage = stageRef.current;
    if (!stage || buckets.length === 0) return null;
    const rect = stage.getBoundingClientRect();
    const ratioX = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const index = Math.round(ratioX * (buckets.length - 1));
    return { index, ratioX };
  };

  const activeBucket =
    selectedIndex !== null && buckets[selectedIndex]
      ? buckets[selectedIndex]
      : buckets[buckets.length - 1];

  const readoutBucket =
    hoverState && buckets[hoverState.index]
      ? buckets[hoverState.index]
      : dragging && selectedIndex !== null && buckets[selectedIndex]
        ? buckets[selectedIndex]
        : null;

  const isDark = theme === "dark";
  const pillAlignRight = hoverState ? hoverState.ratioX > 0.62 : false;

  return (
    <div
      style={{
        height: 68,
        flexShrink: 0,
        padding: "6px clamp(10px, 2vw, 16px)",
        borderBottom: "1px solid var(--border-subtle)",
        background: "var(--bg-surface)",
        display: "flex",
        alignItems: "center",
        gap: "clamp(8px, 1.6vw, 14px)",
        minWidth: 0,
      }}
    >
      <div style={{ width: "clamp(96px, 22vw, 128px)", flexShrink: 0 }}>
        <div
          style={{
            fontSize: 12,
            color: "var(--text-secondary)",
            fontWeight: 500,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {selectedIndex !== null ? "历史定格时刻" : "实时带宽心电"}
        </div>
        <div
          className="tabular"
          style={{ fontSize: 12.5, color: "var(--text-primary)", fontWeight: 500, marginTop: 2 }}
        >
          {activeBucket ? formatClock(activeBucket.timestampMs) : "--:--:--"}
        </div>
      </div>

      <div
        ref={stageRef}
        role="slider"
        aria-label="实时带宽心电时间轴"
        aria-valuemin={0}
        aria-valuemax={Math.max(0, buckets.length - 1)}
        aria-valuenow={selectedIndex ?? Math.max(0, buckets.length - 1)}
        tabIndex={0}
        style={{
          flex: 1,
          minWidth: 0,
          height: 50,
          position: "relative",
          borderRadius: 7,
          background: isDark ? "#0D1017" : "#F8FAFC",
          border: isDark
            ? "1px solid rgba(226, 232, 240, 0.09)"
            : "1px solid rgba(15, 23, 42, 0.08)",
          boxShadow: isDark
            ? "inset 0 1px 2px rgba(0, 0, 0, 0.35)"
            : "inset 0 1px 2px rgba(15, 23, 42, 0.03)",
          cursor: dragging ? "grabbing" : "ew-resize",
          touchAction: "none",
          userSelect: "none",
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragging(true);
          const hit = indexFromClientX(e.clientX);
          if (hit) {
            setHoverState(hit);
            onSelectIndex(hit.index);
          }
        }}
        onPointerMove={(e) => {
          const hit = indexFromClientX(e.clientX);
          if (!hit) return;
          setHoverState(hit);
          if (dragging) {
            onSelectIndex(hit.index);
          }
        }}
        onPointerUp={(e) => {
          if (dragging) {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
            setDragging(false);
          }
        }}
        onPointerCancel={() => {
          setDragging(false);
        }}
        onPointerLeave={() => {
          if (!dragging) {
            setHoverState(null);
          }
        }}
        onDoubleClick={() => {
          onSelectIndex(null);
        }}
        onKeyDown={(e) => {
          if (buckets.length === 0) return;
          if (e.key === "Escape") {
            onSelectIndex(null);
          } else if (e.key === "ArrowLeft") {
            e.preventDefault();
            const cur = selectedIndex ?? buckets.length - 1;
            onSelectIndex(Math.max(0, cur - 1));
          } else if (e.key === "ArrowRight") {
            e.preventDefault();
            const cur = selectedIndex ?? buckets.length - 1;
            const next = cur + 1;
            onSelectIndex(next >= buckets.length - 1 ? null : next);
          }
        }}
      >
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          style={{
            width: "100%",
            height: "100%",
            display: "block",
            borderRadius: 6,
            pointerEvents: "none",
          }}
        />

        {/* Crisp lightweight floating hover/scrub readout pill */}
        {readoutBucket && hoverState && (
          <div
            className="tabular"
            style={{
              position: "absolute",
              top: 4,
              left: pillAlignRight ? undefined : `clamp(6px, calc(${(hoverState.ratioX * 100).toFixed(2)}% + 10px), calc(100% - 210px))`,
              right: pillAlignRight ? `clamp(6px, calc(${((1 - hoverState.ratioX) * 100).toFixed(2)}% + 10px), calc(100% - 210px))` : undefined,
              pointerEvents: "none",
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              padding: "2px 8px",
              borderRadius: 5,
              fontSize: 12,
              lineHeight: 1.35,
              fontWeight: 500,
              whiteSpace: "nowrap",
              background: isDark ? "rgba(18, 21, 28, 0.92)" : "rgba(255, 255, 255, 0.94)",
              border: isDark
                ? "1px solid rgba(226, 232, 240, 0.14)"
                : "1px solid rgba(15, 23, 42, 0.11)",
              boxShadow: isDark
                ? "0 2px 8px rgba(0, 0, 0, 0.35)"
                : "0 2px 8px rgba(15, 23, 42, 0.08)",
              color: "var(--text-primary)",
              zIndex: 4,
            }}
          >
            <span style={{ color: "var(--text-secondary)" }}>
              {formatClock(readoutBucket.timestampMs)}
            </span>
            <span style={{ color: isDark ? "#38BDF8" : "#2563EB", fontWeight: 600 }}>
              ↓ {formatRate(readoutBucket.rxBps, rateUnit)}
            </span>
            <span style={{ color: isDark ? "#FB923C" : "#EA580C", fontWeight: 600 }}>
              ↑ {formatRate(readoutBucket.txBps, rateUnit)}
            </span>
          </div>
        )}
      </div>

      <div
        className="tabular hidden sm:flex"
        style={{
          flexDirection: "column",
          alignItems: "flex-end",
          width: 122,
          flexShrink: 0,
          fontSize: 12,
          color: "var(--text-secondary)",
        }}
      >
        <span>峰值 {formatRate(displayPeak, rateUnit)}</span>
        {selectedIndex !== null ? (
          <button
            type="button"
            onClick={() => onSelectIndex(null)}
            style={{
              marginTop: 2,
              background: "transparent",
              border: "none",
              padding: 0,
              color: isDark ? "#38BDF8" : "#2563EB",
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
