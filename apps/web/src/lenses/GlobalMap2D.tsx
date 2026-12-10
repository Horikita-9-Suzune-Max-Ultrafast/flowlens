import { useEffect, useImperativeHandle, useRef, forwardRef } from "react";
import type { GlobeArc, MotionMode, RateUnit, ResolvedTheme } from "../types/flowlens";
import { getWorldCoastlinePolygons, haversineKm } from "../utils/worldLand";
import { formatRate } from "../utils/format";

export interface GlobeLayerVisibility {
  coastlines: boolean;
  landDots: boolean;
  graticule: boolean;
  pulses: boolean;
  labels: boolean;
  atmosphere: boolean;
}

export interface MapHoverInfo {
  arc: GlobeArc;
  x: number;
  y: number;
  distanceKm: number;
}

export interface GlobalMap2DHandle {
  zoomBy: (factor: number) => void;
  resetView: () => void;
  focusCoord: (lat: number, lon: number, zoom?: number) => void;
  exportPng: () => string | null;
}

interface GlobalMap2DProps {
  arcs: GlobeArc[];
  selectedArcId: string | null;
  theme: ResolvedTheme;
  rateUnit: RateUnit;
  motionMode: MotionMode;
  paused: boolean;
  layers: GlobeLayerVisibility;
  onSelectArc: (arc: GlobeArc) => void;
  onHoverChange: (info: MapHoverInfo | null) => void;
}

interface ProjectedSegment {
  arc: GlobeArc;
  p0: [number, number];
  ctrl: [number, number];
  p1: [number, number];
  isProxyLeg: boolean;
  isAlert: boolean;
  isDirect: boolean;
  width: number;
}

function projectLonLat(
  lon: number,
  lat: number,
  w: number,
  h: number,
  panX: number,
  panY: number,
  zoom: number
): [number, number] {
  // Center longitude around 105°E (Asia-Pacific friendly) so China/APAC, Europe (left), Americas (right) sit cleanly
  let shifted = lon - 105;
  while (shifted > 180) shifted -= 360;
  while (shifted < -180) shifted += 360;

  const baseW = Math.min(w, h * 1.95) * 0.94;
  const baseH = baseW / 2;
  const cx = w * 0.5 + panX;
  const cy = h * 0.52 + panY;

  const x = cx + (shifted / 360) * baseW * zoom;
  const y = cy - (lat / 180) * baseH * zoom;
  return [x, y];
}

function evalQuad(
  p0: [number, number],
  ctrl: [number, number],
  p1: [number, number],
  t: number
): [number, number] {
  const u = 1 - t;
  return [
    u * u * p0[0] + 2 * u * t * ctrl[0] + t * t * p1[0],
    u * u * p0[1] + 2 * u * t * ctrl[1] + t * t * p1[1],
  ];
}

function buildCurveCtrl(
  p0: [number, number],
  p1: [number, number],
  fanIndex: number
): [number, number] {
  const mx = (p0[0] + p1[0]) * 0.5;
  const my = (p0[1] + p1[1]) * 0.5;
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const dist = Math.hypot(dx, dy);
  const lift = Math.min(130, Math.max(22, dist * 0.24)) + (fanIndex % 4) * 11;
  return [mx, my - lift];
}

export const GlobalMap2D = forwardRef<GlobalMap2DHandle, GlobalMap2DProps>(function GlobalMap2D(
  {
    arcs,
    selectedArcId,
    theme,
    rateUnit,
    motionMode,
    paused,
    layers,
    onSelectArc,
    onHoverChange,
  },
  ref
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewRef = useRef({
    panX: 0,
    panY: 0,
    zoom: 1.08,
    targetPanX: 0,
    targetPanY: 0,
    targetZoom: 1.08,
  });
  const segmentsRef = useRef<ProjectedSegment[]>([]);
  const hoveredIdRef = useRef<string | null>(null);
  const wakeLoopRef = useRef<(() => void) | null>(null);
  const propsRef = useRef({
    arcs,
    selectedArcId,
    theme,
    rateUnit,
    motionMode,
    paused,
    layers,
    onSelectArc,
    onHoverChange,
  });
  propsRef.current = {
    arcs,
    selectedArcId,
    theme,
    rateUnit,
    motionMode,
    paused,
    layers,
    onSelectArc,
    onHoverChange,
  };

  useImperativeHandle(ref, () => ({
    zoomBy(factor: number) {
      const v = viewRef.current;
      v.targetZoom = Math.max(0.85, Math.min(4.2, v.targetZoom * factor));
      wakeLoopRef.current?.();
    },
    resetView() {
      const v = viewRef.current;
      v.targetPanX = 0;
      v.targetPanY = 0;
      v.targetZoom = 1.08;
      wakeLoopRef.current?.();
    },
    focusCoord(lat: number, lon: number, zoom = 1.85) {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      const [px, py] = projectLonLat(lon, lat, w, h, 0, 0, zoom);
      const v = viewRef.current;
      v.targetZoom = Math.max(0.85, Math.min(4.2, zoom));
      v.targetPanX = w * 0.5 - px;
      v.targetPanY = h * 0.52 - py;
      wakeLoopRef.current?.();
    },
    exportPng() {
      return canvasRef.current ? canvasRef.current.toDataURL("image/png") : null;
    },
  }));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const polygons = getWorldCoastlinePolygons();
    let rafId = 0;
    let phase = 0;
    let lastTs = performance.now();
    let dragging = false;
    let movedDuringDrag = false;
    let dragStartX = 0;
    let dragStartY = 0;

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, parent.clientWidth);
      const h = Math.max(1, parent.clientHeight);
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const drawFrame = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;

      const {
        arcs: curArcs,
        selectedArcId: curSelectedId,
        theme: curTheme,
        motionMode: curMotion,
        paused: curPaused,
        layers: curLayers,
      } = propsRef.current;

      const isDark = curTheme === "dark";
      const reducedMotion =
        curMotion === "minimal" ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      const v = viewRef.current;
      v.panX += (v.targetPanX - v.panX) * 0.16;
      v.panY += (v.targetPanY - v.panY) * 0.16;
      v.zoom += (v.targetZoom - v.zoom) * 0.16;

      if (!reducedMotion && !curPaused) {
        phase = (phase + dt * 0.36) % 1;
      }

      const w = canvas.clientWidth;
      const h = canvas.clientHeight;

      // Clean ceramic / obsidian optical canvas background
      ctx.fillStyle = isDark ? "#0b0d11" : "#f7f8fa";
      ctx.fillRect(0, 0, w, h);

      // Subtle atmospheric radial vignette behind map
      if (curLayers.atmosphere) {
        const grad = ctx.createRadialGradient(
          w * 0.5 + v.panX * 0.3,
          h * 0.5 + v.panY * 0.3,
          20,
          w * 0.5,
          h * 0.5,
          Math.max(w, h) * 0.65
        );
        if (isDark) {
          grad.addColorStop(0, "rgba(56, 189, 248, 0.08)");
          grad.addColorStop(1, "rgba(11, 13, 17, 0)");
        } else {
          grad.addColorStop(0, "rgba(2, 132, 199, 0.055)");
          grad.addColorStop(1, "rgba(247, 248, 250, 0)");
        }
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);
      }

      // Graticule (30-degree meridians & parallels)
      if (curLayers.graticule) {
        ctx.lineWidth = 1;
        for (let lat = -60; lat <= 60; lat += 30) {
          const [x0, y0] = projectLonLat(-75, lat, w, h, v.panX, v.panY, v.zoom);
          const [x1, y1] = projectLonLat(285, lat, w, h, v.panX, v.panY, v.zoom);
          ctx.strokeStyle =
            lat === 0
              ? isDark
                ? "rgba(148, 163, 184, 0.22)"
                : "rgba(15, 23, 42, 0.12)"
              : isDark
                ? "rgba(148, 163, 184, 0.1)"
                : "rgba(15, 23, 42, 0.055)";
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.stroke();
        }
        for (let lon = -180; lon <= 180; lon += 30) {
          const [x0, y0] = projectLonLat(lon, -80, w, h, v.panX, v.panY, v.zoom);
          const [x1, y1] = projectLonLat(lon, 84, w, h, v.panX, v.panY, v.zoom);
          ctx.strokeStyle = isDark ? "rgba(148, 163, 184, 0.1)" : "rgba(15, 23, 42, 0.055)";
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.stroke();
        }
      }

      // Continents & islands
      if (curLayers.coastlines || curLayers.landDots) {
        ctx.fillStyle = isDark ? "rgba(30, 41, 59, 0.72)" : "rgba(226, 233, 245, 0.85)";
        ctx.strokeStyle = isDark ? "rgba(125, 211, 252, 0.28)" : "rgba(71, 85, 105, 0.34)";
        ctx.lineWidth = 1;

        for (const poly of polygons) {
          ctx.beginPath();
          let prevX = 0;
          let started = false;
          for (const [lon, lat] of poly.ring) {
            const [x, y] = projectLonLat(lon, lat, w, h, v.panX, v.panY, v.zoom);
            // Break stroke cleanly when polygon crosses the antimeridian split
            if (!started || Math.abs(x - prevX) > w * 0.45 * v.zoom) {
              ctx.moveTo(x, y);
              started = true;
            } else {
              ctx.lineTo(x, y);
            }
            prevX = x;
          }
          if (curLayers.landDots) {
            ctx.fill();
          }
          if (curLayers.coastlines) {
            ctx.stroke();
          }
        }
      }

      // Build and draw arcs
      const nextSegments: ProjectedSegment[] = [];
      const destFanCounter = new Map<string, number>();
      const labelAnchors: { key: string; label: string; x: number; y: number; color: string; isOrigin?: boolean }[] = [];
      const seenLabels = new Set<string>();

      const originLat = curArcs[0]?.originLat ?? 31.23;
      const originLon = curArcs[0]?.originLon ?? 121.47;
      const [ox, oy] = projectLonLat(originLon, originLat, w, h, v.panX, v.panY, v.zoom);
      labelAnchors.push({
        key: "origin",
        label: "本机",
        x: ox,
        y: oy,
        color: isDark ? "#38bdf8" : "#0369a1",
        isOrigin: true,
      });

      const activeHighlightId = hoveredIdRef.current ?? curSelectedId;

      for (let i = 0; i < curArcs.length; i++) {
        const arc = curArcs[i];
        const isAlert = arc.riskLevel === "high" || arc.policyAction === "reject";
        const isDirect = arc.policyAction === "direct";
        const isFocused = activeHighlightId === arc.id;
        const dimOthers = Boolean(activeHighlightId) && !isFocused;
        const throughput = arc.rxBps + arc.txBps;
        const baseWidth = isFocused
          ? 2.8
          : Math.min(2.4, Math.max(1.15, 0.9 + Math.log10(Math.max(10, throughput)) * 0.22));

        const destKey = `${arc.targetLat.toFixed(1)},${arc.targetLon.toFixed(1)}`;
        const fan = destFanCounter.get(destKey) ?? 0;
        destFanCounter.set(destKey, fan + 1);

        const pOrigin = projectLonLat(arc.originLon, arc.originLat, w, h, v.panX, v.panY, v.zoom);
        const pTarget = projectLonLat(arc.targetLon, arc.targetLat, w, h, v.panX, v.panY, v.zoom);

        const hasProxyHop =
          arc.policyAction === "proxy" && arc.proxyLat != null && arc.proxyLon != null;

        const drawArcCurve = (
          p0: [number, number],
          p1: [number, number],
          color: string,
          isProxyLeg: boolean,
          offsetSeed: number
        ) => {
          const ctrl = buildCurveCtrl(p0, p1, fan + offsetSeed);
          nextSegments.push({
            arc,
            p0,
            ctrl,
            p1,
            isProxyLeg,
            isAlert,
            isDirect,
            width: baseWidth,
          });

          ctx.save();
          ctx.globalAlpha = dimOthers ? 0.24 : isFocused ? 1 : 0.84;
          ctx.strokeStyle = color;
          ctx.lineWidth = baseWidth;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(p0[0], p0[1]);
          ctx.quadraticCurveTo(ctrl[0], ctrl[1], p1[0], p1[1]);
          ctx.stroke();

          // Traveling optical pulse along active arcs
          if (curLayers.pulses && !dimOthers && (throughput > 0 || isFocused)) {
            const speedBoost = throughput > 500_000 ? 1.35 : throughput > 50_000 ? 1.0 : 0.72;
            const t = (phase * speedBoost + i * 0.17 + (isProxyLeg ? 0 : 0.45)) % 1;
            const [px, py] = evalQuad(p0, ctrl, p1, t);
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(px, py, isFocused ? 3.8 : 2.8, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = 0.28;
            ctx.beginPath();
            ctx.arc(px, py, isFocused ? 7.5 : 5.4, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        };

        if (hasProxyHop) {
          const pProxy = projectLonLat(
            arc.proxyLon!,
            arc.proxyLat!,
            w,
            h,
            v.panX,
            v.panY,
            v.zoom
          );
          const hop1Color = isDark ? "#f59e0b" : "#d97706";
          const hop2Color = isAlert
            ? isDark
              ? "#ef4444"
              : "#dc2626"
            : isDark
              ? "#38bdf8"
              : "#0284c7";
          drawArcCurve(pOrigin, pProxy, hop1Color, true, 0);
          drawArcCurve(pProxy, pTarget, hop2Color, false, 1);

          // Diamond relay beacon
          ctx.save();
          ctx.globalAlpha = dimOthers ? 0.3 : 0.95;
          ctx.fillStyle = hop1Color;
          ctx.translate(pProxy[0], pProxy[1]);
          ctx.rotate(Math.PI / 4);
          ctx.fillRect(-3.4, -3.4, 6.8, 6.8);
          ctx.restore();

          if (arc.proxyNode && !seenLabels.has(`proxy:${arc.proxyNode}`)) {
            seenLabels.add(`proxy:${arc.proxyNode}`);
            labelAnchors.push({
              key: `proxy:${arc.proxyNode}`,
              label: arc.proxyNode,
              x: pProxy[0],
              y: pProxy[1],
              color: hop1Color,
            });
          }
        } else {
          const lineColor = isAlert
            ? isDark
              ? "#ef4444"
              : "#dc2626"
            : isDirect
              ? isDark
                ? "#34d399"
                : "#059669"
              : isDark
                ? "#38bdf8"
                : "#1d4ed8";
          drawArcCurve(pOrigin, pTarget, lineColor, false, 0);
        }

        // Destination beacon
        const destColor = isAlert
          ? isDark
            ? "#ef4444"
            : "#dc2626"
          : isDirect
            ? isDark
              ? "#34d399"
              : "#059669"
            : isDark
              ? "#38bdf8"
              : "#0284c7";
        ctx.save();
        ctx.globalAlpha = dimOthers ? 0.3 : 1;
        ctx.fillStyle = destColor;
        ctx.beginPath();
        ctx.arc(pTarget[0], pTarget[1], isFocused ? 4.8 : 3.4, 0, Math.PI * 2);
        ctx.fill();
        if (isFocused) {
          ctx.strokeStyle = destColor;
          ctx.lineWidth = 1.5;
          ctx.globalAlpha = 0.45;
          ctx.beginPath();
          ctx.arc(pTarget[0], pTarget[1], 9.5, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();

        if (!seenLabels.has(arc.targetCountry)) {
          seenLabels.add(arc.targetCountry);
          labelAnchors.push({
            key: arc.targetCountry,
            label: arc.targetCountry,
            x: pTarget[0],
            y: pTarget[1],
            color: destColor,
          });
        }
      }

      segmentsRef.current = nextSegments;

      // Origin hub concentric beacon
      ctx.save();
      ctx.fillStyle = isDark ? "#38bdf8" : "#0284c7";
      ctx.beginPath();
      ctx.arc(ox, oy, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = isDark ? "rgba(56, 189, 248, 0.45)" : "rgba(2, 132, 199, 0.35)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(ox, oy, 9.5 + (reducedMotion ? 0 : Math.sin(phase * Math.PI * 2) * 2.5), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Decluttered crisp hub labels
      if (curLayers.labels) {
        ctx.font = '600 11px "Segoe UI Variable Text", "Microsoft YaHei UI", sans-serif';
        const placed: { x: number; y: number; w: number; h: number }[] = [];
        for (const item of labelAnchors) {
          if (item.x < 18 || item.x > w - 18 || item.y < 18 || item.y > h - 18) continue;
          const tw = ctx.measureText(item.label).width + 12;
          const th = 19;
          const lx = item.x + 8;
          const ly = item.y - 10;
          const overlaps = placed.some(
            (b) => lx < b.x + b.w + 4 && lx + tw + 4 > b.x && ly < b.y + b.h + 2 && ly + th + 2 > b.y
          );
          if (overlaps && !item.isOrigin) continue;
          placed.push({ x: lx, y: ly, w: tw, h: th });

          ctx.fillStyle = isDark ? "rgba(18, 21, 28, 0.84)" : "rgba(255, 255, 255, 0.88)";
          ctx.strokeStyle = isDark ? "rgba(226, 232, 240, 0.14)" : "rgba(15, 23, 42, 0.12)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(lx, ly - 13, tw, th, 5);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = item.color;
          ctx.fillText(item.label, lx + 6, ly);
        }
      }
    };

    const stopLoop = () => {
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const tick = (now: number) => {
      if (document.hidden) {
        rafId = 0;
        return;
      }
      drawFrame(now);
      const { motionMode: curMotion, paused: curPaused } = propsRef.current;
      const reduced =
        curMotion === "minimal" ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const v = viewRef.current;
      const settling =
        Math.abs(v.targetPanX - v.panX) > 0.25 ||
        Math.abs(v.targetPanY - v.panY) > 0.25 ||
        Math.abs(v.targetZoom - v.zoom) > 0.002;
      if ((reduced || curPaused) && !settling && !dragging) {
        rafId = 0;
        return;
      }
      rafId = requestAnimationFrame(tick);
    };

    const ensureLoop = () => {
      if (document.hidden || rafId !== 0) return;
      lastTs = performance.now();
      rafId = requestAnimationFrame(tick);
    };
    wakeLoopRef.current = ensureLoop;

    const hitTestArc = (mx: number, my: number): GlobeArc | null => {
      let best: GlobeArc | null = null;
      let bestDist = 11;
      for (const seg of segmentsRef.current) {
        for (let s = 0; s <= 20; s++) {
          const [px, py] = evalQuad(seg.p0, seg.ctrl, seg.p1, s / 20);
          const d = Math.hypot(px - mx, py - my);
          if (d < bestDist) {
            bestDist = d;
            best = seg.arc;
          }
        }
      }
      return best;
    };

    const onPointerDown = (e: PointerEvent) => {
      dragging = true;
      movedDuringDrag = false;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      canvas.setPointerCapture(e.pointerId);
      ensureLoop();
    };

    const onPointerMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      if (dragging) {
        const dx = e.clientX - dragStartX;
        const dy = e.clientY - dragStartY;
        if (Math.hypot(dx, dy) > 3) movedDuringDrag = true;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        const v = viewRef.current;
        v.panX += dx;
        v.panY += dy;
        v.targetPanX = v.panX;
        v.targetPanY = v.panY;
        ensureLoop();
        return;
      }

      const hit = hitTestArc(mx, my);
      const nextId = hit?.id ?? null;
      canvas.style.cursor = hit ? "pointer" : "grab";
      if (nextId !== hoveredIdRef.current) {
        hoveredIdRef.current = nextId;
        ensureLoop();
      }
      if (hit) {
        propsRef.current.onHoverChange({
          arc: hit,
          x: mx,
          y: my,
          distanceKm: haversineKm(hit.originLat, hit.originLon, hit.targetLat, hit.targetLon),
        });
      } else {
        propsRef.current.onHoverChange(null);
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      if (dragging && !movedDuringDrag) {
        const hit = hitTestArc(mx, my);
        if (hit) {
          propsRef.current.onSelectArc(hit);
        }
      }
      dragging = false;
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    };

    const onPointerLeave = () => {
      hoveredIdRef.current = null;
      propsRef.current.onHoverChange(null);
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.16 : 0.86;
      const v = viewRef.current;
      v.targetZoom = Math.max(0.85, Math.min(4.2, v.targetZoom * factor));
      ensureLoop();
    };

    const onDoubleClick = () => {
      const v = viewRef.current;
      v.targetPanX = 0;
      v.targetPanY = 0;
      v.targetZoom = 1.08;
      ensureLoop();
    };

    const onVisibility = () => {
      if (document.hidden) {
        stopLoop();
      } else {
        ensureLoop();
      }
    };

    const ro = new ResizeObserver(() => {
      resize();
      drawFrame(performance.now());
    });
    if (canvas.parentElement) ro.observe(canvas.parentElement);

    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointerleave", onPointerLeave);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("dblclick", onDoubleClick);
    document.addEventListener("visibilitychange", onVisibility);

    ensureLoop();

    return () => {
      stopLoop();
      wakeLoopRef.current = null;
      ro.disconnect();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("dblclick", onDoubleClick);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // Trigger an immediate redraw when props change in paused/reduced-motion mode
  useEffect(() => {
    wakeLoopRef.current?.();
  }, [arcs, selectedArcId, theme, rateUnit, motionMode, paused, layers]);

  return (
    <canvas
      ref={canvasRef}
      aria-label={`2D 全球平面航线图，当前显示 ${arcs.length} 条航线`}
      data-rate-unit={rateUnit}
      style={{
        display: "block",
        width: "100%",
        height: "100%",
        cursor: "grab",
      }}
    />
  );
});

export function formatHoverSummary(info: MapHoverInfo, rateUnit: RateUnit): string {
  return `${info.arc.appName} ${formatRate(info.arc.rxBps + info.arc.txBps, rateUnit)}`;
}
