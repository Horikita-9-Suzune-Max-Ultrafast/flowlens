import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { Flip } from "gsap/Flip";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppIcon } from "../components/AppIcon";
import type { SankeyColumn, SankeyGraph, SankeyLink, SankeyNode, TrafficLogEntry } from "../types/flowlens";
import {
  updateDampedPeak,
  type MotionMode,
  type RateUnit,
} from "../utils/ecgMath";
import { formatBytes, formatRate } from "../utils/format";

gsap.registerPlugin(useGSAP, Flip);

export interface SankeyRiverLensProps {
  graph: SankeyGraph;
  logs: TrafficLogEntry[];
  theme: "dark" | "light";
  selectedFlowId: string | null;
  onSelectFlow: (entry: TrafficLogEntry) => void;
  onFilterProcess: (processName: string | null) => void;
  rateUnit?: RateUnit;
  motionMode?: MotionMode;
}

const COLUMNS: { id: SankeyColumn; title: string }[] = [
  { id: "app", title: "本机应用" },
  { id: "channel", title: "出口与代理通道" },
  { id: "service", title: "目标服务" },
  { id: "region", title: "地区与风险态" },
];

interface NodeRect {
  left: number;
  right: number;
  centerY: number;
  height: number;
}

function hashSeed(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

interface LinkPalette {
  stops: [number, string][];
  filament: string;
  particleCore: string;
  particleRing: string;
  particleHalo: string;
}

function getLinkPalette(link: SankeyLink, isDark: boolean, alpha: number): LinkPalette {
  const isHighRisk = link.riskLevel === "high" || link.policyAction === "reject";
  const isUpload = link.txBps > link.rxBps * 1.6 && link.txBps > 32_000;
  const isBidi = link.rxBps > 50_000 && link.txBps > 50_000;
  const isDirect = link.policyAction === "direct";

  if (isDark) {
    if (isHighRisk) {
      return {
        stops: [
          [0, `rgba(239, 68, 68, ${alpha})`],
          [1, `rgba(244, 63, 94, ${Math.min(1, alpha * 1.08)})`],
        ],
        filament: `rgba(251, 113, 133, ${Math.min(1, alpha * 0.85)})`,
        particleCore: "rgba(255, 232, 235, 0.96)",
        particleRing: "rgba(244, 63, 94, 0.92)",
        particleHalo: "rgba(244, 63, 94, 0.28)",
      };
    }
    if (isUpload) {
      return {
        stops: [
          [0, `rgba(245, 132, 66, ${alpha})`],
          [1, `rgba(244, 114, 148, ${alpha})`],
        ],
        filament: `rgba(251, 146, 60, ${Math.min(1, alpha * 0.85)})`,
        particleCore: "rgba(255, 241, 224, 0.96)",
        particleRing: "rgba(249, 115, 22, 0.9)",
        particleHalo: "rgba(249, 115, 22, 0.26)",
      };
    }
    if (isBidi) {
      return {
        stops: [
          [0, `rgba(59, 130, 246, ${alpha})`],
          [0.5, `rgba(139, 92, 246, ${Math.min(1, alpha * 1.05)})`],
          [1, `rgba(34, 211, 238, ${alpha})`],
        ],
        filament: `rgba(167, 139, 250, ${Math.min(1, alpha * 0.8)})`,
        particleCore: "rgba(237, 233, 254, 0.96)",
        particleRing: "rgba(139, 92, 246, 0.9)",
        particleHalo: "rgba(139, 92, 246, 0.28)",
      };
    }
    if (isDirect) {
      return {
        stops: [
          [0, `rgba(34, 197, 162, ${alpha})`],
          [1, `rgba(56, 189, 248, ${alpha})`],
        ],
        filament: `rgba(52, 211, 153, ${Math.min(1, alpha * 0.8)})`,
        particleCore: "rgba(220, 252, 242, 0.96)",
        particleRing: "rgba(16, 185, 129, 0.9)",
        particleHalo: "rgba(16, 185, 129, 0.26)",
      };
    }
    return {
      stops: [
        [0, `rgba(59, 130, 246, ${alpha})`],
        [1, `rgba(34, 211, 238, ${alpha})`],
      ],
      filament: `rgba(56, 189, 248, ${Math.min(1, alpha * 0.8)})`,
      particleCore: "rgba(224, 249, 255, 0.96)",
      particleRing: "rgba(56, 189, 248, 0.92)",
      particleHalo: "rgba(56, 189, 248, 0.28)",
    };
  }

  // Calibrated Precision Light Palette (luminous, crisp jewel tones on #FFFFFF ceramic surface)
  if (isHighRisk) {
    return {
      stops: [
        [0, `rgba(225, 29, 72, ${alpha})`],
        [1, `rgba(244, 63, 94, ${Math.min(1, alpha * 1.05)})`],
      ],
      filament: `rgba(225, 29, 72, ${Math.min(1, alpha * 1.15)})`,
      particleCore: "rgba(255, 255, 255, 0.98)",
      particleRing: "#E11D48",
      particleHalo: "rgba(225, 29, 72, 0.22)",
    };
  }
  if (isUpload) {
    return {
      stops: [
        [0, `rgba(234, 88, 12, ${alpha})`],
        [1, `rgba(249, 115, 22, ${alpha})`],
      ],
      filament: `rgba(234, 88, 12, ${Math.min(1, alpha * 1.1)})`,
      particleCore: "rgba(255, 255, 255, 0.98)",
      particleRing: "#EA580C",
      particleHalo: "rgba(234, 88, 12, 0.22)",
    };
  }
  if (isBidi) {
    return {
      stops: [
        [0, `rgba(37, 99, 235, ${alpha})`],
        [0.5, `rgba(124, 58, 237, ${Math.min(1, alpha * 1.06)})`],
        [1, `rgba(14, 165, 233, ${alpha})`],
      ],
      filament: `rgba(109, 40, 217, ${Math.min(1, alpha * 1.05)})`,
      particleCore: "rgba(255, 255, 255, 0.98)",
      particleRing: "#6D28D9",
      particleHalo: "rgba(124, 58, 237, 0.22)",
    };
  }
  if (isDirect) {
    return {
      stops: [
        [0, `rgba(5, 150, 105, ${alpha})`],
        [1, `rgba(14, 165, 233, ${alpha})`],
      ],
      filament: `rgba(5, 150, 105, ${Math.min(1, alpha * 1.08)})`,
      particleCore: "rgba(255, 255, 255, 0.98)",
      particleRing: "#059669",
      particleHalo: "rgba(5, 150, 105, 0.22)",
    };
  }
  return {
    stops: [
      [0, `rgba(37, 99, 235, ${alpha})`],
      [1, `rgba(2, 132, 199, ${alpha})`],
    ],
    filament: `rgba(37, 99, 235, ${Math.min(1, alpha * 1.08)})`,
    particleCore: "rgba(255, 255, 255, 0.98)",
    particleRing: "#2563EB",
    particleHalo: "rgba(37, 99, 235, 0.22)",
  };
}

export function SankeyRiverLens({
  graph,
  logs,
  theme,
  selectedFlowId,
  onSelectFlow,
  onFilterProcess,
  rateUnit = "bytes",
  motionMode = "smooth",
}: SankeyRiverLensProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const innerStageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const nodeElemsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const prevFlipRef = useRef<Flip.FlipState | null>(null);

  const [metricMode, setMetricMode] = useState<"rate" | "bytes">("rate");
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);

  // Persistent refs so the Canvas rAF loop NEVER tears down or resets particle phases every 500ms
  const graphRef = useRef<SankeyGraph>(graph);
  const metricModeRef = useRef<"rate" | "bytes">(metricMode);
  const connectedNodesRef = useRef<Set<string> | null>(null);
  const themeRef = useRef<"dark" | "light">(theme);
  const motionModeRef = useRef<MotionMode>(motionMode);
  const reducedMotionRef = useRef<boolean>(false);

  // Per-link smooth interpolation state (widths, highlight alphas, monotonic particle phases)
  const linkWidthsRef = useRef<Map<string, number>>(new Map());
  const linkAlphasRef = useRef<Map<string, number>>(new Map());
  const linkPhasesRef = useRef<Map<string, number>>(new Map());
  const dampedMaxWeightRef = useRef<number>(1024);

  const rafIdRef = useRef<number>(0);
  const lastTsRef = useRef<number>(0);

  const columnsData = useMemo(() => {
    const map: Record<SankeyColumn, SankeyNode[]> = {
      app: [],
      channel: [],
      service: [],
      region: [],
    };
    for (const node of graph.nodes) {
      map[node.column]?.push(node);
    }
    return map;
  }, [graph.nodes]);

  const orderSignature = useMemo(
    () => graph.nodes.map((n) => n.id).join("|"),
    [graph.nodes]
  );

  // GSAP Flip damped reordering (strictly honors prefers-reduced-motion & minimal motionMode)
  useGSAP(
    () => {
      if (motionMode === "minimal") {
        prevFlipRef.current = null;
        return;
      }
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        if (prevFlipRef.current) {
          Flip.from(prevFlipRef.current, {
            duration: 0.28,
            ease: "power2.out",
            simple: true,
            prune: true,
          });
        }
        const nodes = stageRef.current?.querySelectorAll(".fl-sankey-node");
        if (nodes && nodes.length > 0) {
          prevFlipRef.current = Flip.getState(nodes);
        }
      });
      return () => mm.revert();
    },
    { scope: stageRef, dependencies: [orderSignature, motionMode] }
  );

  // Connected set for hover/focus highlighting
  const focusId = hoveredNodeId ?? activeNodeId;
  const connectedNodes = useMemo(() => {
    if (!focusId) return null;
    const set = new Set<string>([focusId]);
    for (let pass = 0; pass < 3; pass++) {
      for (const link of graph.links) {
        if (set.has(link.source)) set.add(link.target);
        if (set.has(link.target)) set.add(link.source);
      }
    }
    return set;
  }, [focusId, graph.links]);

  const drawFrame = useCallback((now: number, staticOnly: boolean) => {
    const container = innerStageRef.current ?? stageRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dt =
      lastTsRef.current > 0
        ? Math.min(0.05, Math.max(0.001, (now - lastTsRef.current) / 1000))
        : 0.016;
    lastTsRef.current = now;

    const curGraph = graphRef.current;
    const curMetricMode = metricModeRef.current;
    const curConnected = connectedNodesRef.current;
    const isDark = themeRef.current === "dark";
    const isMinimal =
      staticOnly || motionModeRef.current === "minimal" || reducedMotionRef.current;

    const stageRect = container.getBoundingClientRect();
    const width = Math.max(1, stageRect.width);
    const height = Math.max(1, stageRect.height);

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.max(1, Math.round(width * dpr));
    const targetH = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    if (curGraph.links.length === 0) return;

    const rects = new Map<string, NodeRect>();
    nodeElemsRef.current.forEach((el, id) => {
      if (!el || !el.isConnected) return;
      const r = el.getBoundingClientRect();
      rects.set(id, {
        left: r.left - stageRect.left,
        right: r.right - stageRect.left,
        centerY: r.top - stageRect.top + r.height / 2,
        height: r.height,
      });
    });

    let targetMaxWeight = 1;
    for (let i = 0; i < curGraph.links.length; i++) {
      const l = curGraph.links[i];
      const w = curMetricMode === "rate" ? l.rxBps + l.txBps : l.totalBytes;
      if (w > targetMaxWeight) targetMaxWeight = w;
    }

    if (isMinimal) {
      dampedMaxWeightRef.current = targetMaxWeight;
    } else {
      dampedMaxWeightRef.current = updateDampedPeak(
        dampedMaxWeightRef.current,
        targetMaxWeight,
        dt,
        { attackSec: 0.24, releaseSec: 1.8, minPeak: 1 }
      );
    }
    const maxWeight = Math.max(1, dampedMaxWeightRef.current);

    const widthLerp = isMinimal ? 1 : Math.min(1, dt * 8);
    const alphaLerp = isMinimal ? 1 : Math.min(1, dt * 12);

    // Prune stale link entries periodically to avoid unbounded map growth
    if (linkWidthsRef.current.size > curGraph.links.length + 32) {
      const liveIds = new Set(curGraph.links.map((l) => l.id));
      for (const key of linkWidthsRef.current.keys()) {
        if (!liveIds.has(key)) {
          linkWidthsRef.current.delete(key);
          linkAlphasRef.current.delete(key);
          linkPhasesRef.current.delete(key);
        }
      }
    }

    // Pass 1: Smooth Bezier Ribbons (additive "screen" on dark, crisp "source-over" on white)
    ctx.globalCompositeOperation = isDark ? "screen" : "source-over";

    interface ActiveParticleJob {
      x0: number;
      y0: number;
      cx: number;
      x1: number;
      y1: number;
      lineW: number;
      phase: number;
      count: number;
      palette: LinkPalette;
    }
    const particleJobs: ActiveParticleJob[] = [];

    for (let i = 0; i < curGraph.links.length; i++) {
      const link = curGraph.links[i];
      const src = rects.get(link.source);
      const dst = rects.get(link.target);
      if (!src || !dst) continue;

      const isHighlighted =
        !curConnected ||
        (curConnected.has(link.source) && curConnected.has(link.target));

      const weight = curMetricMode === "rate" ? link.rxBps + link.txBps : link.totalBytes;
      const ratio = Math.min(1, Math.max(0, weight / maxWeight));
      const targetW = 2.2 + Math.sqrt(ratio) * 21.8;

      const prevW = linkWidthsRef.current.get(link.id);
      const lineW = prevW === undefined ? targetW : prevW + (targetW - prevW) * widthLerp;
      linkWidthsRef.current.set(link.id, lineW);

      const targetAlpha = isHighlighted ? (isDark ? 0.48 : 0.34) : isDark ? 0.08 : 0.055;
      const prevA = linkAlphasRef.current.get(link.id);
      const alpha = prevA === undefined ? targetAlpha : prevA + (targetAlpha - prevA) * alphaLerp;
      linkAlphasRef.current.set(link.id, alpha);

      const x0 = src.right;
      const y0 = src.centerY;
      const x1 = dst.left;
      const y1 = dst.centerY;
      const cx = (x0 + x1) * 0.5;

      const palette = getLinkPalette(link, isDark, alpha);
      const grad = ctx.createLinearGradient(x0, y0, x1, y1);
      for (let s = 0; s < palette.stops.length; s++) {
        grad.addColorStop(palette.stops[s][0], palette.stops[s][1]);
      }

      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.bezierCurveTo(cx, y0, cx, y1, x1, y1);
      ctx.strokeStyle = grad;
      ctx.lineWidth = lineW;
      ctx.lineCap = "butt";
      ctx.stroke();

      // Subtle center optical filament on light mode so thin & crossing flows stay razor-clear
      if (!isDark && isHighlighted && lineW >= 2.2) {
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.bezierCurveTo(cx, y0, cx, y1, x1, y1);
        ctx.strokeStyle = palette.filament;
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }

      // Queue real-throughput-driven directional light particles (STRICTLY STATIC when minimal or rate <= 1024)
      const activeRate = link.rxBps + link.txBps;
      if (!isMinimal && activeRate > 1024 && isHighlighted) {
        const speed = gsap.utils.clamp(
          0.18,
          1.05,
          gsap.utils.mapRange(1024, 6_000_000, 0.22, 0.98, activeRate)
        );
        const prevPhase = linkPhasesRef.current.get(link.id) ?? hashSeed(link.id);
        const nextPhase = (prevPhase + dt * speed) % 1;
        linkPhasesRef.current.set(link.id, nextPhase);

        const count = activeRate > 1_000_000 ? 3 : 2;
        particleJobs.push({
          x0,
          y0,
          cx,
          x1,
          y1,
          lineW,
          phase: nextPhase,
          count,
          palette,
        });
      }
    }

    // Pass 2: Crisp Luminous Particles in "source-over" so they gleam clearly on BOTH white and dark surfaces
    if (particleJobs.length > 0) {
      ctx.globalCompositeOperation = "source-over";
      for (let j = 0; j < particleJobs.length; j++) {
        const job = particleJobs[j];
        const r = Math.max(2.1, Math.min(3.4, job.lineW * 0.19));

        for (let p = 0; p < job.count; p++) {
          const t = (job.phase + p / job.count) % 1;
          const inv = 1 - t;
          const px =
            inv * inv * inv * job.x0 +
            3 * inv * inv * t * job.cx +
            3 * inv * t * t * job.cx +
            t * t * t * job.x1;
          const py =
            inv * inv * inv * job.y0 +
            3 * inv * inv * t * job.y0 +
            3 * inv * t * t * job.y1 +
            t * t * t * job.y1;

          // Soft tinted halo
          ctx.beginPath();
          ctx.arc(px, py, r + 2.2, 0, Math.PI * 2);
          ctx.fillStyle = job.palette.particleHalo;
          ctx.fill();

          // Luminous core + crisp chromatic rim
          ctx.beginPath();
          ctx.arc(px, py, r, 0, Math.PI * 2);
          ctx.fillStyle = job.palette.particleCore;
          ctx.fill();
          ctx.lineWidth = isDark ? 1.1 : 1.45;
          ctx.strokeStyle = job.palette.particleRing;
          ctx.stroke();
        }
      }
    }
  }, []);

  const stopLoop = useCallback(() => {
    if (rafIdRef.current) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = 0;
    }
  }, []);

  const ensureLoopOrStaticDraw = useCallback(() => {
    if (document.hidden) {
      stopLoop();
      return;
    }

    const isMinimal = motionModeRef.current === "minimal" || reducedMotionRef.current;
    if (isMinimal) {
      stopLoop();
      drawFrame(performance.now(), true);
      return;
    }

    if (rafIdRef.current) return;

    lastTsRef.current = performance.now();
    const tick = (now: number) => {
      if (document.hidden || motionModeRef.current === "minimal" || reducedMotionRef.current) {
        rafIdRef.current = 0;
        return;
      }
      drawFrame(now, false);
      rafIdRef.current = requestAnimationFrame(tick);
    };
    rafIdRef.current = requestAnimationFrame(tick);
  }, [drawFrame, stopLoop]);

  // Sync live props into refs without tearing down the rAF loop
  useEffect(() => {
    graphRef.current = graph;
    metricModeRef.current = metricMode;
    connectedNodesRef.current = connectedNodes;
    themeRef.current = theme;
    motionModeRef.current = motionMode;

    ensureLoopOrStaticDraw();
  }, [graph, metricMode, connectedNodes, theme, motionMode, ensureLoopOrStaticDraw]);

  const hasNodes = graph.nodes.length > 0;

  // Single lifecycle effect: document.hidden pause + prefers-reduced-motion
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotionRef.current = mq.matches;

    const handleMq = (e: MediaQueryListEvent) => {
      reducedMotionRef.current = e.matches;
      ensureLoopOrStaticDraw();
    };

    const handleVisibility = () => {
      if (document.hidden) {
        stopLoop();
      } else {
        lastTsRef.current = performance.now();
        ensureLoopOrStaticDraw();
      }
    };

    mq.addEventListener("change", handleMq);
    document.addEventListener("visibilitychange", handleVisibility);
    ensureLoopOrStaticDraw();

    return () => {
      mq.removeEventListener("change", handleMq);
      document.removeEventListener("visibilitychange", handleVisibility);
      stopLoop();
    };
  }, [ensureLoopOrStaticDraw, stopLoop]);

  // Observe inner stage size whenever nodes mount/resize (never resets particle phases)
  useEffect(() => {
    if (!hasNodes) return;
    const el = innerStageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (!document.hidden) {
        drawFrame(
          performance.now(),
          motionModeRef.current === "minimal" || reducedMotionRef.current
        );
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasNodes, drawFrame]);

  const handleNodeClick = (node: SankeyNode) => {
    const next = activeNodeId === node.id ? null : node.id;
    setActiveNodeId(next);
    if (node.column === "app" && !node.isOtherBucket) {
      onFilterProcess(next ? node.subtitle || node.label : null);
    }
    const matchedLog =
      logs.find((l) => l.id === node.sampleFlowId) ||
      logs.find(
        (l) =>
          l.process.displayName === node.label ||
          l.serviceName === node.label ||
          l.routeChannel === node.label ||
          l.geo.countryName === node.label
      );
    if (matchedLog) {
      onSelectFlow(matchedLog);
    }
  };

  return (
    <section
      aria-label="四段式动态流向河主画布"
      style={{
        flex: 1,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        padding: "12px 16px 10px",
        gap: 10,
        overflow: "hidden",
      }}
    >
      {/* Compact Lens Header Bar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
          flexShrink: 0,
        }}
      >
        <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
          <h1 style={{ margin: 0, fontSize: 15, fontWeight: 600, letterSpacing: "-0.015em" }}>
            实时流量走向河
          </h1>
          <span style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
            悬停任意节点聚焦端到端链路，点击右侧展开流量解剖并联动底部日志
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div className="fl-segmented" role="tablist" aria-label="带宽口径">
            <button
              type="button"
              className="fl-seg-item"
              data-active={metricMode === "rate"}
              onClick={() => setMetricMode("rate")}
            >
              实时速率
            </button>
            <button
              type="button"
              className="fl-seg-item"
              data-active={metricMode === "bytes"}
              onClick={() => setMetricMode("bytes")}
            >
              累计流量
            </button>
          </div>
          {activeNodeId && (
            <button
              type="button"
              className="fl-btn"
              onClick={() => {
                setActiveNodeId(null);
                onFilterProcess(null);
              }}
            >
              清除聚焦
            </button>
          )}
        </div>
      </div>

      {/* 4-Column Sankey Stage */}
      <div
        ref={stageRef}
        style={{
          position: "relative",
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          overflowX: "auto",
          borderRadius: "var(--radius-outer)",
          border: "1px solid var(--border-subtle)",
          background: "var(--bg-surface)",
          boxShadow: "var(--specular-top)",
          padding: "14px 16px",
        }}
      >
        {graph.nodes.length === 0 ? (
          <div
            style={{
              height: "100%",
              minHeight: 280,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              color: "var(--text-secondary)",
              gap: 8,
            }}
          >
            <div style={{ fontSize: 14, fontWeight: 500, color: "var(--text-primary)" }}>
              当前暂无活跃网络流
            </div>
            <div style={{ fontSize: 12.5 }}>
              可正常打开网页或切换顶栏「全场景演示」查看四段流向与多节点代理效果
            </div>
          </div>
        ) : (
          <div
            ref={innerStageRef}
            style={{
              position: "relative",
              minHeight: "100%",
              minWidth: "max(100%, 640px)",
            }}
          >
            <canvas
              ref={canvasRef}
              aria-hidden="true"
              style={{
                position: "absolute",
                inset: 0,
                width: "100%",
                height: "100%",
                pointerEvents: "none",
                zIndex: 1,
              }}
            />

            <div
              style={{
                position: "relative",
                zIndex: 2,
                display: "grid",
                gridTemplateColumns: "repeat(4, minmax(146px, 1fr))",
                gap: "clamp(18px, 3vw, 52px)",
                minHeight: "100%",
                alignItems: "start",
              }}
            >
              {COLUMNS.map((col) => (
                <div
                  key={col.id}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                    minWidth: 0,
                  }}
                >
                  <div
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      color: "var(--text-secondary)",
                      padding: "0 4px 4px",
                    }}
                  >
                    {col.title}
                  </div>

                  {columnsData[col.id].map((node) => {
                    const dimmed = connectedNodes !== null && !connectedNodes.has(node.id);
                    const selected =
                      activeNodeId === node.id ||
                      (selectedFlowId !== null && node.sampleFlowId === selectedFlowId);
                    const metricText =
                      metricMode === "rate"
                        ? formatRate(node.rxBps + node.txBps, rateUnit)
                        : formatBytes(node.totalBytes);
                    const borderAccent =
                      node.riskLevel === "high" || node.policyAction === "reject"
                        ? "var(--flow-reject)"
                        : node.policyAction === "proxy"
                          ? "var(--flow-rx-shift)"
                          : node.policyAction === "direct"
                            ? "var(--flow-direct)"
                            : "var(--border-strong)";

                    return (
                      <button
                        key={node.id}
                        type="button"
                        className="fl-sankey-node"
                        ref={(el) => {
                          if (el) nodeElemsRef.current.set(node.id, el);
                          else nodeElemsRef.current.delete(node.id);
                        }}
                        onMouseEnter={() => setHoveredNodeId(node.id)}
                        onMouseLeave={() => setHoveredNodeId(null)}
                        onClick={() => handleNodeClick(node)}
                        style={{
                          width: "100%",
                          textAlign: "left",
                          display: "flex",
                          alignItems: "center",
                          gap: 10,
                          padding: "9px 11px",
                          borderRadius: "var(--radius-inner)",
                          border: selected
                            ? "1px solid var(--flow-rx-shift)"
                            : "1px solid var(--border-subtle)",
                          borderLeft: `3px solid ${borderAccent}`,
                          background: selected ? "var(--bg-active)" : "var(--bg-elevated)",
                          boxShadow: "var(--specular-top)",
                          color: "var(--text-primary)",
                          cursor: "pointer",
                          opacity: dimmed ? 0.28 : 1,
                          minWidth: 0,
                          transition:
                            motionMode === "minimal"
                              ? "none"
                              : "opacity 160ms ease, background-color 150ms ease, border-color 150ms ease, transform 140ms var(--ease-out)",
                        }}
                      >
                        {col.id === "app" && <AppIcon iconKey={node.iconKey} size={16} />}
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: 13,
                              fontWeight: 600,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                              color:
                                node.riskLevel === "high"
                                  ? "var(--flow-reject)"
                                  : "var(--text-primary)",
                            }}
                          >
                            {node.label}
                          </div>
                          <div
                            className="tabular"
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                              marginTop: 2,
                              fontSize: 12,
                              color: "var(--text-secondary)",
                            }}
                          >
                            <span
                              style={{
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {node.subtitle || `${node.activeFlows} 条连接`}
                            </span>
                            <span
                              style={{
                                flexShrink: 0,
                                fontWeight: 500,
                                color: "var(--text-primary)",
                              }}
                            >
                              {metricText}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
