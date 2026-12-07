export type EcgSmoothingMode = "balanced" | "calm" | "raw";
export type MotionMode = "smooth" | "minimal";
export type RateUnit = "bytes" | "bits";

export interface Point2D {
  x: number;
  y: number;
}

export interface CubicSegment {
  x0: number;
  y0: number;
  cp1x: number;
  cp1y: number;
  cp2x: number;
  cp2y: number;
  x1: number;
  y1: number;
}

export interface DampedPeakOptions {
  /** Fast attack time constant in seconds (default: 0.18s) */
  attackSec?: number;
  /** Calm slow release time constant in seconds (default: 2.2s) */
  releaseSec?: number;
  /** Floor minimum peak value (default: 1024 B/s) */
  minPeak?: number;
}

export interface AnomalyMarkerInput {
  index: number;
  severity: number;
}

export interface CollapsedAnomalyMarker {
  index: number;
  x: number;
  severity: number;
}

function sanitizeNonNegative(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Adaptive zero-phase smoothing filter for bandwidth time series.
 * All kernels are convex combinations (non-negative weights summing to 1),
 * guaranteeing zero undershoot below 0 and exact preservation of constant signals.
 */
export function smoothSeries(
  values: readonly number[],
  mode: EcgSmoothingMode = "balanced"
): number[] {
  const n = values.length;
  if (n === 0) return [];
  if (n === 1) return [sanitizeNonNegative(values[0])];

  const clean = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    clean[i] = sanitizeNonNegative(values[i]);
  }

  if (mode === "raw") {
    return clean;
  }

  const kernel =
    mode === "calm"
      ? [0.08, 0.21, 0.42, 0.21, 0.08]
      : [0.22, 0.56, 0.22];
  const half = (kernel.length - 1) >> 1;
  const out = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let k = -half; k <= half; k++) {
      const idx = i + k < 0 ? 0 : i + k >= n ? n - 1 : i + k;
      acc += clean[idx] * kernel[k + half];
    }
    out[i] = acc < 0 ? 0 : acc;
  }

  return out;
}

/**
 * Asymmetric damped peak envelope:
 * - Fast attack (~180ms) smoothly accommodates sudden traffic spikes without clipping.
 * - Calm slow release (~2.2s) prevents jarring Y-axis pumping when spikes recede.
 */
export function updateDampedPeak(
  current: number,
  target: number,
  dt: number,
  options?: DampedPeakOptions
): number {
  const minPeak = options?.minPeak ?? 1024;
  const safeTarget = Math.max(minPeak, Number.isFinite(target) ? target : minPeak);

  if (!Number.isFinite(current) || current <= 0) {
    return safeTarget;
  }

  const safeCurrent = Math.max(minPeak, current);
  if (!Number.isFinite(dt) || dt <= 0) {
    return safeCurrent;
  }

  const tau =
    safeTarget > safeCurrent
      ? (options?.attackSec ?? 0.18)
      : (options?.releaseSec ?? 2.2);

  const alpha = 1 - Math.exp(-dt / Math.max(0.001, tau));
  const next = safeCurrent + (safeTarget - safeCurrent) * alpha;
  return Math.max(minPeak, next);
}

/**
 * Fritsch-Carlson Monotone Cubic Hermite Spline (with Brodlie/Fritsch-Butland
 * weighted harmonic tangents).
 * Preserves local monotonicity between every pair of samples:
 * - Zero overshoot above local peaks
 * - Zero undershoot below 0 / chart baseline
 * - Smooth C1 optical oscilloscope curves without jagged sawtooth corners
 */
export function computeMonotoneCubicSegments(
  points: readonly Point2D[]
): CubicSegment[] {
  const n = points.length;
  if (n < 2) return [];

  if (n === 2) {
    const p0 = points[0];
    const p1 = points[1];
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    return [
      {
        x0: p0.x,
        y0: p0.y,
        cp1x: p0.x + dx / 3,
        cp1y: p0.y + dy / 3,
        cp2x: p1.x - dx / 3,
        cp2y: p1.y - dy / 3,
        x1: p1.x,
        y1: p1.y,
      },
    ];
  }

  const h = new Array<number>(n - 1);
  const delta = new Array<number>(n - 1);

  for (let i = 0; i < n - 1; i++) {
    const dx = points[i + 1].x - points[i].x;
    h[i] = dx;
    delta[i] = Math.abs(dx) > 1e-9 ? (points[i + 1].y - points[i].y) / dx : 0;
  }

  const m = new Array<number>(n).fill(0);

  // Endpoint tangents clamped to preserve monotonicity near boundaries
  m[0] = delta[0];
  m[n - 1] = delta[n - 2];

  for (let i = 1; i < n - 1; i++) {
    const dPrev = delta[i - 1];
    const dNext = delta[i];
    if (dPrev === 0 || dNext === 0 || (dPrev > 0 && dNext < 0) || (dPrev < 0 && dNext > 0)) {
      // Local extremum or flat segment -> horizontal tangent guarantees zero overshoot
      m[i] = 0;
    } else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      m[i] = (w1 + w2) / (w1 / dPrev + w2 / dNext);
    }
  }

  // Fritsch-Carlson monotonicity circle clamp (alpha^2 + beta^2 <= 9)
  for (let i = 0; i < n - 1; i++) {
    const d = delta[i];
    if (d === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    let alpha = m[i] / d;
    let beta = m[i + 1] / d;

    if (alpha < 0) {
      m[i] = 0;
      alpha = 0;
    }
    if (beta < 0) {
      m[i + 1] = 0;
      beta = 0;
    }

    const radiusSq = alpha * alpha + beta * beta;
    if (radiusSq > 9) {
      const tau = 3 / Math.sqrt(radiusSq);
      m[i] = tau * alpha * d;
      m[i + 1] = tau * beta * d;
    }
  }

  const segments: CubicSegment[] = [];
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const dx = h[i];
    if (Math.abs(dx) <= 1e-9) continue;
    segments.push({
      x0: p0.x,
      y0: p0.y,
      cp1x: p0.x + dx / 3,
      cp1y: p0.y + (m[i] * dx) / 3,
      cp2x: p1.x - dx / 3,
      cp2y: p1.y - (m[i + 1] * dx) / 3,
      x1: p1.x,
      y1: p1.y,
    });
  }

  return segments;
}

/**
 * Evaluate a cubic Bezier segment at parameter t in [0, 1].
 */
export function evalCubicBezier(seg: CubicSegment, t: number): Point2D {
  const u = 1 - t;
  const u2 = u * u;
  const t2 = t * t;
  const b0 = u2 * u;
  const b1 = 3 * u2 * t;
  const b2 = 3 * u * t2;
  const b3 = t2 * t;
  return {
    x: b0 * seg.x0 + b1 * seg.cp1x + b2 * seg.cp2x + b3 * seg.x1,
    y: b0 * seg.y0 + b1 * seg.cp1y + b2 * seg.cp2y + b3 * seg.y1,
  };
}

/**
 * Trace a monotone cubic spline directly onto a Canvas 2D context.
 * When closeBaselineY is provided, closes the path down to the baseline for gradient area fills.
 */
export function traceMonotoneCubicCanvas(
  ctx: CanvasRenderingContext2D,
  points: readonly Point2D[],
  closeBaselineY?: number
): boolean {
  const segments = computeMonotoneCubicSegments(points);
  if (segments.length === 0) return false;

  ctx.beginPath();
  ctx.moveTo(segments[0].x0, segments[0].y0);
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    ctx.bezierCurveTo(s.cp1x, s.cp1y, s.cp2x, s.cp2y, s.x1, s.y1);
  }

  if (closeBaselineY !== undefined) {
    const last = segments[segments.length - 1];
    ctx.lineTo(last.x1, closeBaselineY);
    ctx.lineTo(segments[0].x0, closeBaselineY);
    ctx.closePath();
  }

  return true;
}

/**
 * Build crisp SVG monotone cubic line & closed area path strings.
 */
export function monotoneCubicSvgPaths(
  points: readonly Point2D[],
  baselineY: number
): { linePath: string; areaPath: string } {
  const segments = computeMonotoneCubicSegments(points);
  if (segments.length === 0) {
    return { linePath: "", areaPath: "" };
  }

  const parts: string[] = [`M ${segments[0].x0.toFixed(1)},${segments[0].y0.toFixed(1)}`];
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    parts.push(
      `C ${s.cp1x.toFixed(1)},${s.cp1y.toFixed(1)} ${s.cp2x.toFixed(1)},${s.cp2y.toFixed(1)} ${s.x1.toFixed(1)},${s.y1.toFixed(1)}`
    );
  }

  const linePath = parts.join(" ");
  const last = segments[segments.length - 1];
  const areaPath = `${linePath} L ${last.x1.toFixed(1)},${baselineY.toFixed(1)} L ${segments[0].x0.toFixed(1)},${baselineY.toFixed(1)} Z`;
  return { linePath, areaPath };
}

/**
 * Collapse adjacent anomaly markers so the timeline top margin never becomes
 * a flashing red barcode. Markers closer than minGapPx merge, keeping the highest severity.
 */
export function collapseAnomalyMarkers(
  anomalies: readonly AnomalyMarkerInput[],
  totalCount: number,
  plotWidth: number,
  minGapPx = 18
): CollapsedAnomalyMarker[] {
  if (anomalies.length === 0 || totalCount < 2 || plotWidth <= 0) return [];

  const step = plotWidth / (totalCount - 1);
  const sorted = [...anomalies]
    .filter((a) => a.severity > 0 && a.index >= 0 && a.index < totalCount)
    .sort((a, b) => a.index - b.index);

  const result: CollapsedAnomalyMarker[] = [];
  for (const item of sorted) {
    const x = item.index * step;
    const prev = result[result.length - 1];
    if (!prev || x - prev.x >= minGapPx) {
      result.push({ index: item.index, x, severity: item.severity });
    } else if (item.severity > prev.severity) {
      // Replace with stronger anomaly inside the same minimum-spacing cluster
      result[result.length - 1] = { index: item.index, x, severity: item.severity };
    }
  }

  return result;
}
