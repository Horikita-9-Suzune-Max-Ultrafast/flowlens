import { describe, expect, it } from "vitest";
import {
  collapseAnomalyMarkers,
  computeMonotoneCubicSegments,
  evalCubicBezier,
  monotoneCubicSvgPaths,
  smoothSeries,
  updateDampedPeak,
} from "./ecgMath";

describe("ecgMath — Monotone Cubic Hermite Spline", () => {
  it("never overshoots peaks or undershoots zero on sharp impulse spikes", () => {
    // Sharp impulse from 0 -> 100 -> 0 -> 80 -> 0 (classic ECG sawtooth stress test)
    const raw = [0, 0, 100, 0, 0, 80, 80, 0, 0];
    const pts = raw.map((val, i) => ({ x: i * 10, y: 100 - val })); // Canvas inverted Y: baseline = 100, peak = 0
    const segments = computeMonotoneCubicSegments(pts);

    expect(segments).toHaveLength(pts.length - 1);

    for (const seg of segments) {
      const lo = Math.min(seg.y0, seg.y1);
      const hi = Math.max(seg.y0, seg.y1);
      for (let step = 0; step <= 20; step++) {
        const t = step / 20;
        const p = evalCubicBezier(seg, t);
        // Must remain strictly within [lo, hi] (zero overshoot/undershoot)
        expect(p.y).toBeGreaterThanOrEqual(lo - 1e-6);
        expect(p.y).toBeLessThanOrEqual(hi + 1e-6);
        // Never dip below baseline (y > 100) or shoot above ceiling (y < 0)
        expect(p.y).toBeLessThanOrEqual(100 + 1e-6);
        expect(p.y).toBeGreaterThanOrEqual(0 - 1e-6);
      }
    }
  });

  it("handles edge cases (< 2 points, 2 points, flat series) cleanly", () => {
    expect(computeMonotoneCubicSegments([])).toEqual([]);
    expect(computeMonotoneCubicSegments([{ x: 0, y: 10 }])).toEqual([]);

    const two = computeMonotoneCubicSegments([
      { x: 0, y: 40 },
      { x: 20, y: 10 },
    ]);
    expect(two).toHaveLength(1);
    const mid = evalCubicBezier(two[0], 0.5);
    expect(mid.x).toBeCloseTo(10, 5);
    expect(mid.y).toBeCloseTo(25, 5);

    const flat = monotoneCubicSvgPaths(
      [
        { x: 0, y: 50 },
        { x: 10, y: 50 },
        { x: 20, y: 50 },
      ],
      50
    );
    expect(flat.linePath.startsWith("M 0.0,50.0 C ")).toBe(true);
    expect(flat.areaPath.endsWith("Z")).toBe(true);
  });
});

describe("ecgMath — Damped Peak Scale", () => {
  it("rises quickly on spikes (fast attack ~180ms) and decays calmly (slow release ~2.2s)", () => {
    const start = 2000;
    const spike = 20_000;

    // After 180ms attack, should cover ~63.2% of upward jump
    const afterAttack = updateDampedPeak(start, spike, 0.18);
    expect(afterAttack).toBeGreaterThan(start + (spike - start) * 0.6);
    expect(afterAttack).toBeLessThan(spike);

    // After same 180ms release, should decay gently (< 10% drop — no violent Y-axis snap)
    const afterShortRelease = updateDampedPeak(spike, start, 0.18);
    expect(afterShortRelease).toBeGreaterThan(spike - (spike - start) * 0.1);
    expect(afterShortRelease).toBeLessThan(spike);

    // After 2.2s release, should cover ~63.2% of downward decay
    const afterFullRelease = updateDampedPeak(spike, start, 2.2);
    const expected = spike + (start - spike) * (1 - Math.exp(-1));
    expect(afterFullRelease).toBeCloseTo(expected, 1);
  });

  it("enforces floor minPeak and initializes cleanly from 0 or NaN", () => {
    expect(updateDampedPeak(0, 500, 0.016)).toBe(1024);
    expect(updateDampedPeak(Number.NaN, 5000, 0.016)).toBe(5000);
    expect(updateDampedPeak(2000, 100, 10)).toBeGreaterThanOrEqual(1024);
  });
});

describe("ecgMath — Adaptive Smoothing Filter", () => {
  it("keeps raw untouched, smooths balanced lightly, and damps calm more strongly", () => {
    const series = [0, 0, 1000, 0, 0];

    const raw = smoothSeries(series, "raw");
    expect(raw).toEqual([0, 0, 1000, 0, 0]);

    const balanced = smoothSeries(series, "balanced");
    expect(balanced[2]).toBeCloseTo(560, 5);
    expect(balanced[1]).toBeCloseTo(220, 5);
    expect(balanced[3]).toBeCloseTo(220, 5);

    const calm = smoothSeries(series, "calm");
    expect(calm[2]).toBeCloseTo(420, 5);
    expect(calm[2]).toBeLessThan(balanced[2]);
    expect(calm.every((v) => v >= 0)).toBe(true);
  });

  it("preserves constant series exactly across all smoothing modes", () => {
    const constant = [4096, 4096, 4096, 4096, 4096, 4096];
    for (const mode of ["raw", "balanced", "calm"] as const) {
      const smoothed = smoothSeries(constant, mode);
      for (const v of smoothed) {
        expect(v).toBeCloseTo(4096, 6);
      }
    }
  });
});

describe("ecgMath — Anomaly Marker Thinning", () => {
  it("collapses dense anomaly bursts to maintain minimum pixel spacing (no red barcode)", () => {
    // 180 consecutive anomaly buckets across 720px plot (4px per bucket)
    const dense = Array.from({ length: 180 }, (_, index) => ({
      index,
      severity: index % 10 === 0 ? 3 : 1,
    }));
    const collapsed = collapseAnomalyMarkers(dense, 180, 720, 18);

    // Every pair of markers must respect >= 18px spacing (except when cluster peak replaces earlier marker)
    expect(collapsed.length).toBeLessThanOrEqual(Math.ceil(720 / 18) + 1);
    expect(collapsed.length).toBeGreaterThan(0);
    for (let i = 1; i < collapsed.length; i++) {
      expect(collapsed[i].x - collapsed[i - 1].x).toBeGreaterThanOrEqual(14);
    }
  });
});
