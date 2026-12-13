import type { SankeyLink } from "../types/flowlens";

export interface SankeyNodeRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  centerY: number;
  height: number;
}

export interface RibbonGeometry {
  link: SankeyLink;
  x0: number;
  y0Top: number;
  y0Bot: number;
  y0Mid: number;
  x1: number;
  y1Top: number;
  y1Bot: number;
  y1Mid: number;
  cx0: number;
  cx1: number;
  thickness0: number;
  thickness1: number;
  midThickness: number;
  weight: number;
  ratio: number;
  isIdle: boolean;
}

export interface CubicSample {
  x: number;
  y: number;
  dx: number;
  dy: number;
  angle: number;
}

/**
 * Evaluates a cubic Bezier curve and its first-derivative tangent at parameter `t` in [0, 1].
 */
export function sampleCubicWithTangent(
  x0: number,
  y0: number,
  cx0: number,
  cy0: number,
  cx1: number,
  cy1: number,
  x1: number,
  y1: number,
  t: number
): CubicSample {
  const u = 1 - t;
  const uu = u * u;
  const tt = t * t;

  const x = uu * u * x0 + 3 * uu * t * cx0 + 3 * u * tt * cx1 + tt * t * x1;
  const y = uu * u * y0 + 3 * uu * t * cy0 + 3 * u * tt * cy1 + tt * t * y1;

  const dx = 3 * uu * (cx0 - x0) + 6 * u * t * (cx1 - cx0) + 3 * tt * (x1 - cx1);
  const dy = 3 * uu * (cy0 - y0) + 6 * u * t * (cy1 - cy0) + 3 * tt * (y1 - cy1);

  return {
    x,
    y,
    dx,
    dy,
    angle: Math.atan2(dy, dx),
  };
}

/**
 * Evaluates only the 1D cubic Bezier value at parameter `t`.
 */
function cubic1D(p0: number, c0: number, c1: number, p1: number, t: number): number {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * c0 + 3 * u * t * t * c1 + t * t * t * p1;
}

/**
 * Computes non-overlapping, Y-sorted stacked port slices on both source (right edge)
 * and target (left edge) of every Sankey node, producing filled Bezier ribbon polygons
 * with smooth horizontal curvature and safe border-radius clearance.
 */
export function computeRibbonGeometries(
  links: SankeyLink[],
  rects: Map<string, SankeyNodeRect>,
  getWeight: (link: SankeyLink) => number,
  maxWeight: number,
  smoothedWidths?: Map<string, number>
): RibbonGeometry[] {
  interface PendingLink {
    link: SankeyLink;
    src: SankeyNodeRect;
    dst: SankeyNodeRect;
    weight: number;
    ratio: number;
    isIdle: boolean;
    desiredThickness: number;
    y0Top: number;
    y0Bot: number;
    y1Top: number;
    y1Bot: number;
  }

  const safeMax = Math.max(1, maxWeight);
  const pending: PendingLink[] = [];
  const bySource = new Map<string, PendingLink[]>();
  const byTarget = new Map<string, PendingLink[]>();

  for (let i = 0; i < links.length; i++) {
    const link = links[i];
    const src = rects.get(link.source);
    const dst = rects.get(link.target);
    if (!src || !dst) continue;

    const weight = Math.max(0, getWeight(link));
    const isIdle = weight <= 0;
    const ratio = Math.min(1, weight / safeMax);
    const targetThickness = isIdle ? 1.4 : 2.6 + Math.pow(ratio, 0.56) * 16.4;
    const desiredThickness = smoothedWidths?.get(link.id) ?? targetThickness;

    const item: PendingLink = {
      link,
      src,
      dst,
      weight,
      ratio,
      isIdle,
      desiredThickness,
      y0Top: src.centerY,
      y0Bot: src.centerY,
      y1Top: dst.centerY,
      y1Bot: dst.centerY,
    };
    pending.push(item);

    let srcBucket = bySource.get(link.source);
    if (!srcBucket) {
      srcBucket = [];
      bySource.set(link.source, srcBucket);
    }
    srcBucket.push(item);

    let dstBucket = byTarget.get(link.target);
    if (!dstBucket) {
      dstBucket = [];
      byTarget.set(link.target, dstBucket);
    }
    dstBucket.push(item);
  }

  const PORT_INSET = 8;
  const MIN_PORT_SLICE = 1.15;

  // Allocate non-overlapping right-edge outgoing ports sorted by destination Y
  bySource.forEach((items) => {
    items.sort(
      (a, b) => a.dst.centerY - b.dst.centerY || a.link.id.localeCompare(b.link.id)
    );
    const rect = items[0].src;
    const availH = Math.max(6, rect.height - PORT_INSET * 2);
    const gap = items.length > 1 ? Math.min(1.6, availH / (items.length * 4)) : 0;
    const totalGap = gap * Math.max(0, items.length - 1);
    const sumRaw = items.reduce((acc, it) => acc + it.desiredThickness, 0);
    const scale = sumRaw > 0 ? Math.min(1, Math.max(0.15, (availH - totalGap) / sumRaw)) : 1;

    const heights = items.map((it) => Math.max(MIN_PORT_SLICE, it.desiredThickness * scale));
    const totalH = heights.reduce((a, b) => a + b, 0) + totalGap;
    const finalScale = totalH > availH && totalH > 0 ? availH / totalH : 1;

    const usedH = totalH * finalScale;
    let cursorY = rect.centerY - usedH * 0.5;
    for (let i = 0; i < items.length; i++) {
      const h = heights[i] * finalScale;
      items[i].y0Top = cursorY;
      items[i].y0Bot = cursorY + h;
      cursorY += h + gap * finalScale;
    }
  });

  // Allocate non-overlapping left-edge incoming ports sorted by source Y
  byTarget.forEach((items) => {
    items.sort(
      (a, b) => a.src.centerY - b.src.centerY || a.link.id.localeCompare(b.link.id)
    );
    const rect = items[0].dst;
    const availH = Math.max(6, rect.height - PORT_INSET * 2);
    const gap = items.length > 1 ? Math.min(1.6, availH / (items.length * 4)) : 0;
    const totalGap = gap * Math.max(0, items.length - 1);
    const sumRaw = items.reduce((acc, it) => acc + it.desiredThickness, 0);
    const scale = sumRaw > 0 ? Math.min(1, Math.max(0.15, (availH - totalGap) / sumRaw)) : 1;

    const heights = items.map((it) => Math.max(MIN_PORT_SLICE, it.desiredThickness * scale));
    const totalH = heights.reduce((a, b) => a + b, 0) + totalGap;
    const finalScale = totalH > availH && totalH > 0 ? availH / totalH : 1;

    const usedH = totalH * finalScale;
    let cursorY = rect.centerY - usedH * 0.5;
    for (let i = 0; i < items.length; i++) {
      const h = heights[i] * finalScale;
      items[i].y1Top = cursorY;
      items[i].y1Bot = cursorY + h;
      cursorY += h + gap * finalScale;
    }
  });

  return pending.map((it) => {
    const x0 = it.src.right;
    const x1 = it.dst.left;
    const dx = Math.max(8, x1 - x0);
    const handle = dx * 0.48;
    const thickness0 = Math.max(1, it.y0Bot - it.y0Top);
    const thickness1 = Math.max(1, it.y1Bot - it.y1Top);
    return {
      link: it.link,
      x0,
      y0Top: it.y0Top,
      y0Bot: it.y0Bot,
      y0Mid: (it.y0Top + it.y0Bot) * 0.5,
      x1,
      y1Top: it.y1Top,
      y1Bot: it.y1Bot,
      y1Mid: (it.y1Top + it.y1Bot) * 0.5,
      cx0: x0 + handle,
      cx1: x1 - handle,
      thickness0,
      thickness1,
      midThickness: (thickness0 + thickness1) * 0.5,
      weight: it.weight,
      ratio: it.ratio,
      isIdle: it.isIdle,
    };
  });
}

/**
 * Finds the best Sankey ribbon under stage-local pointer coordinates `(mx, my)`.
 * Uses monotonic binary refinement along horizontal Bezier X(t) for sub-pixel accuracy.
 */
export function hitTestRibbon(
  mx: number,
  my: number,
  ribbons: RibbonGeometry[]
): RibbonGeometry | null {
  let best: RibbonGeometry | null = null;
  let bestDist = Number.POSITIVE_INFINITY;

  for (let i = 0; i < ribbons.length; i++) {
    const r = ribbons[i];
    if (mx < r.x0 - 2 || mx > r.x1 + 2) continue;
    const minY = Math.min(r.y0Top, r.y1Top) - 7;
    const maxY = Math.max(r.y0Bot, r.y1Bot) + 7;
    if (my < minY || my > maxY) continue;

    // Solve monotonic cubic X(t) = mx via 6 binary search steps
    let lo = 0;
    let hi = 1;
    for (let iter = 0; iter < 6; iter++) {
      const mid = (lo + hi) * 0.5;
      const xMid = cubic1D(r.x0, r.cx0, r.cx1, r.x1, mid);
      if (xMid < mx) lo = mid;
      else hi = mid;
    }
    const t = (lo + hi) * 0.5;
    const yTop = cubic1D(r.y0Top, r.y0Top, r.y1Top, r.y1Top, t);
    const yBot = cubic1D(r.y0Bot, r.y0Bot, r.y1Bot, r.y1Bot, t);
    const pad = Math.max(3.5, (8 - r.midThickness) * 0.5);

    if (my >= yTop - pad && my <= yBot + pad) {
      const yCenter = (yTop + yBot) * 0.5;
      const dist = Math.abs(my - yCenter) - (r.isIdle ? -2.5 : 0);
      if (dist < bestDist || (Math.abs(dist - bestDist) < 0.5 && best && r.weight > best.weight)) {
        best = r;
        bestDist = dist;
      }
    }
  }

  return best;
}
