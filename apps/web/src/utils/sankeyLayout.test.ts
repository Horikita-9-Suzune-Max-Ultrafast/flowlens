import { describe, expect, it } from "vitest";
import type { SankeyLink } from "../types/flowlens";
import {
  computeRibbonGeometries,
  hitTestRibbon,
  sampleCubicWithTangent,
  type SankeyNodeRect,
} from "./sankeyLayout";

function makeLink(id: string, source: string, target: string, rxBps: number): SankeyLink {
  return {
    id,
    source,
    target,
    rxBps,
    txBps: 0,
    totalBytes: rxBps * 10,
    policyAction: "proxy",
    riskLevel: "normal",
    sampleFlowId: null,
  };
}

describe("sankeyLayout", () => {
  it("stacks outgoing ports in destination-Y order without overflowing node height", () => {
    const rects = new Map<string, SankeyNodeRect>([
      ["a", { left: 0, right: 180, top: 40, bottom: 96, centerY: 68, height: 56 }],
      ["b_bottom", { left: 340, right: 520, top: 220, bottom: 276, centerY: 248, height: 56 }],
      ["b_top", { left: 340, right: 520, top: 20, bottom: 76, centerY: 48, height: 56 }],
      ["b_mid", { left: 340, right: 520, top: 120, bottom: 176, centerY: 148, height: 56 }],
    ]);

    const links = [
      makeLink("a->bot", "a", "b_bottom", 40_000),
      makeLink("a->top", "a", "b_top", 80_000),
      makeLink("a->mid", "a", "b_mid", 60_000),
    ];

    const ribbons = computeRibbonGeometries(
      links,
      rects,
      (l) => l.rxBps + l.txBps,
      80_000
    );

    const byId = new Map(ribbons.map((r) => [r.link.id, r]));
    const rTop = byId.get("a->top")!;
    const rMid = byId.get("a->mid")!;
    const rBot = byId.get("a->bot")!;

    // Sorted vertically by destination centerY to eliminate port-edge crossings
    expect(rTop.y0Top).toBeLessThan(rMid.y0Top);
    expect(rMid.y0Top).toBeLessThan(rBot.y0Top);
    expect(rTop.y0Bot).toBeLessThanOrEqual(rMid.y0Top + 0.001);
    expect(rMid.y0Bot).toBeLessThanOrEqual(rBot.y0Top + 0.001);

    // Strictly stays inside safe node vertical bounds (top+8 .. bottom-8)
    expect(rTop.y0Top).toBeGreaterThanOrEqual(48 - 0.5);
    expect(rBot.y0Bot).toBeLessThanOrEqual(88 + 0.5);
  });

  it("samples cubic Bezier endpoints and horizontal tangent accurately", () => {
    const start = sampleCubicWithTangent(100, 50, 180, 50, 220, 150, 300, 150, 0);
    const end = sampleCubicWithTangent(100, 50, 180, 50, 220, 150, 300, 150, 1);
    const mid = sampleCubicWithTangent(100, 50, 180, 50, 220, 150, 300, 150, 0.5);

    expect(start.x).toBeCloseTo(100, 4);
    expect(start.y).toBeCloseTo(50, 4);
    expect(start.angle).toBeCloseTo(0, 4);

    expect(end.x).toBeCloseTo(300, 4);
    expect(end.y).toBeCloseTo(150, 4);

    expect(mid.x).toBeCloseTo(200, 4);
    expect(mid.y).toBeCloseTo(100, 4);
    expect(mid.dy).toBeGreaterThan(0);
  });

  it("hits the ribbon under the pointer and ignores empty gutter areas", () => {
    const rects = new Map<string, SankeyNodeRect>([
      ["src", { left: 0, right: 180, top: 20, bottom: 76, centerY: 48, height: 56 }],
      ["dst", { left: 360, right: 540, top: 20, bottom: 76, centerY: 48, height: 56 }],
    ]);
    const links = [makeLink("src->dst", "src", "dst", 50_000)];
    const ribbons = computeRibbonGeometries(links, rects, (l) => l.rxBps, 50_000);

    const hit = hitTestRibbon(270, 48, ribbons);
    expect(hit?.link.id).toBe("src->dst");

    const miss = hitTestRibbon(270, 180, ribbons);
    expect(miss).toBeNull();
  });
});
