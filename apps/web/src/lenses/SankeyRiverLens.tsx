import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { Flip } from "gsap/Flip";
import { useEffect, useMemo, useRef, useState } from "react";
import { AppIcon } from "../components/AppIcon";
import type { SankeyColumn, SankeyGraph, SankeyLink, SankeyNode, TrafficLogEntry } from "../types/flowlens";
import { formatBytes, formatRate } from "../utils/format";

gsap.registerPlugin(useGSAP, Flip);

interface SankeyRiverLensProps {
  graph: SankeyGraph;
  logs: TrafficLogEntry[];
  theme: "dark" | "light";
  selectedFlowId: string | null;
  onSelectFlow: (entry: TrafficLogEntry) => void;
  onFilterProcess: (processName: string | null) => void;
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

export function SankeyRiverLens({
  graph,
  logs,
  theme,
  selectedFlowId,
  onSelectFlow,
  onFilterProcess,
}: SankeyRiverLensProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const nodeElemsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const prevFlipRef = useRef<Flip.FlipState | null>(null);

  const [metricMode, setMetricMode] = useState<"rate" | "bytes">("rate");
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);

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

  // GSAP Flip damped reordering (strictly honors prefers-reduced-motion via gsap.matchMedia)
  useGSAP(
    () => {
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
    { scope: stageRef, dependencies: [orderSignature] }
  );

  // Connected set for hover/focus highlighting
  const focusId = hoveredNodeId ?? activeNodeId;
  const connectedNodes = useMemo(() => {
    if (!focusId) return null;
    const set = new Set<string>([focusId]);
    // Forward + backward propagation across the 4-stage DAG
    for (let pass = 0; pass < 3; pass++) {
      for (const link of graph.links) {
        if (set.has(link.source)) set.add(link.target);
        if (set.has(link.target)) set.add(link.source);
      }
    }
    return set;
  }, [focusId, graph.links]);

  // High-DPI Canvas 2D Bezier ribbons + real-throughput-driven directional light particles
  useEffect(() => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let rafId = 0;
    let phase = 0;
    let lastTs = performance.now();

    const measureRects = (): { width: number; height: number; rects: Map<string, NodeRect> } => {
      const stageRect = stage.getBoundingClientRect();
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
      return { width: stageRect.width, height: stageRect.height, rects };
    };

    const maxWeight = Math.max(
      1,
      ...graph.links.map((l) =>
        metricMode === "rate" ? l.rxBps + l.txBps : l.totalBytes
      )
    );

    const drawFrame = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      if (!reducedMotion) {
        phase += dt;
      }

      const { width, height, rects } = measureRects();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const targetW = Math.max(1, Math.floor(width * dpr));
      const targetH = Math.max(1, Math.floor(height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const isDark = theme === "dark";
      ctx.globalCompositeOperation = isDark ? "screen" : "multiply";

      for (const link of graph.links) {
        const src = rects.get(link.source);
        const dst = rects.get(link.target);
        if (!src || !dst) continue;

        const isHighlighted =
          !connectedNodes ||
          (connectedNodes.has(link.source) && connectedNodes.has(link.target));
        const weight = metricMode === "rate" ? link.rxBps + link.txBps : link.totalBytes;
        const lineW = gsap.utils.clamp(
          2.2,
          26,
          gsap.utils.mapRange(0, maxWeight, 2.5, 25, Math.sqrt(weight / maxWeight) * maxWeight)
        );

        const x0 = src.right;
        const y0 = src.centerY;
        const x1 = dst.left;
        const y1 = dst.centerY;
        const cx = (x0 + x1) * 0.5;

        const grad = ctx.createLinearGradient(x0, y0, x1, y1);
        const alpha = isHighlighted ? (isDark ? 0.52 : 0.42) : 0.08;

        if (link.riskLevel === "high" || link.policyAction === "reject") {
          grad.addColorStop(0, `rgba(239, 68, 68, ${alpha})`);
          grad.addColorStop(1, `rgba(244, 63, 94, ${alpha * 1.1})`);
        } else if (link.txBps > link.rxBps * 1.6 && link.txBps > 32_000) {
          // Upload-dominant warm amber -> coral shift
          grad.addColorStop(0, `rgba(245, 132, 66, ${alpha})`);
          grad.addColorStop(1, `rgba(244, 114, 148, ${alpha})`);
        } else if (link.rxBps > 50_000 && link.txBps > 50_000) {
          // Bidirectional luminous overlap ("1 + 1 = 3" indigo-violet third color)
          grad.addColorStop(0, `rgba(59, 130, 246, ${alpha})`);
          grad.addColorStop(0.5, `rgba(139, 92, 246, ${alpha * 1.05})`);
          grad.addColorStop(1, `rgba(34, 211, 238, ${alpha})`);
        } else if (link.policyAction === "direct") {
          grad.addColorStop(0, `rgba(34, 197, 162, ${alpha})`);
          grad.addColorStop(1, `rgba(56, 189, 248, ${alpha})`);
        } else {
          // Default download cobalt -> electric cyan hue shift
          grad.addColorStop(0, `rgba(59, 130, 246, ${alpha})`);
          grad.addColorStop(1, `rgba(34, 211, 238, ${alpha})`);
        }

        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.bezierCurveTo(cx, y0, cx, y1, x1, y1);
        ctx.strokeStyle = grad;
        ctx.lineWidth = lineW;
        ctx.lineCap = "butt";
        ctx.stroke();

        // Real-throughput-driven directional light particles (STRICTLY STATIC when rate == 0)
        const activeRate = link.rxBps + link.txBps;
        if (!reducedMotion && activeRate > 1024 && isHighlighted) {
          const speed = gsap.utils.clamp(
            0.18,
            1.15,
            gsap.utils.mapRange(1024, 6_000_000, 0.22, 1.05, activeRate)
          );
          const count = activeRate > 1_000_000 ? 3 : 2;
          for (let p = 0; p < count; p++) {
            const t = (phase * speed + p / count) % 1;
            const inv = 1 - t;
            const px =
              inv * inv * inv * x0 +
              3 * inv * inv * t * cx +
              3 * inv * t * t * cx +
              t * t * t * x1;
            const py =
              inv * inv * inv * y0 +
              3 * inv * inv * t * y0 +
              3 * inv * t * t * y1 +
              t * t * t * y1;

            ctx.beginPath();
            ctx.arc(px, py, Math.max(1.8, Math.min(3.2, lineW * 0.18)), 0, Math.PI * 2);
            ctx.fillStyle =
              link.riskLevel === "high"
                ? "rgba(254, 202, 202, 0.92)"
                : link.txBps > link.rxBps * 1.6
                  ? "rgba(254, 215, 170, 0.92)"
                  : "rgba(186, 244, 255, 0.92)";
            ctx.fill();
          }
        }
      }

      if (!reducedMotion) {
        rafId = requestAnimationFrame(drawFrame);
      }
    };

    rafId = requestAnimationFrame(drawFrame);
    return () => cancelAnimationFrame(rafId);
  }, [graph, metricMode, connectedNodes, theme]);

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
        <div style={{ display: "flex", alignItems: "baseline", gap: 12 }}>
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
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            pointerEvents: "none",
          }}
        />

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
                      ? formatRate(node.rxBps + node.txBps)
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
                          "opacity 160ms ease, background-color 150ms ease, border-color 150ms ease, transform 140ms var(--ease-out)",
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
                          <span style={{ flexShrink: 0, fontWeight: 500, color: "var(--text-primary)" }}>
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
        )}
      </div>
    </section>
  );
}
