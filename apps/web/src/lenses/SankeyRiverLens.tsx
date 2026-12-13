import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { Flip } from "gsap/Flip";
import {
  Activity,
  AlertTriangle,
  Ban,
  ChevronRight,
  Cloud,
  Globe,
  Globe2,
  Home,
  Laptop,
  Layers,
  MapPin,
  MessageSquare,
  Radio,
  Server,
  Shield,
  Sparkles,
  Waypoints,
  Wifi,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { AppIcon } from "../components/AppIcon";
import type {
  PolicyAction,
  SankeyColumn,
  SankeyGraph,
  SankeyLink,
  SankeyNode,
  TrafficLogEntry,
} from "../types/flowlens";
import {
  updateDampedPeak,
  type MotionMode,
  type RateUnit,
} from "../utils/ecgMath";
import { formatBytes, formatRate, policyLabel } from "../utils/format";
import {
  computeRibbonGeometries,
  hitTestRibbon,
  sampleCubicWithTangent,
  type RibbonGeometry,
  type SankeyNodeRect,
} from "../utils/sankeyLayout";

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
  { id: "channel", title: "出站通道" },
  { id: "service", title: "目标服务" },
  { id: "region", title: "地理出口" },
];

const LEGEND_ITEMS: { label: string; colorVar: string }[] = [
  { label: "代理隧道", colorVar: "var(--flow-rx-base)" },
  { label: "直连网卡", colorVar: "var(--flow-direct)" },
  { label: "上行偏重", colorVar: "var(--flow-tx-base)" },
  { label: "本地环回", colorVar: "var(--flow-local)" },
  { label: "拦截 / 高危", colorVar: "var(--flow-reject)" },
];

function hashSeed(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

/**
 * Normalizes process display labels on the client as well so even an already-running
 * backend binary immediately distinguishes `Antigravity.exe` vs `language_server.exe`
 * and `msedge.exe` vs `msedgewebview2.exe`.
 */
function displayNodeLabel(node: SankeyNode): string {
  if (node.column === "app" && node.subtitle) {
    const sub = node.subtitle.toLowerCase();
    if (sub === "antigravity.exe" && node.label === "Antigravity 语言服务") {
      return "Antigravity IDE";
    }
    if (sub === "msedgewebview2.exe" && node.label === "Microsoft Edge") {
      return "Edge WebView2";
    }
  }
  return node.label;
}

type SemanticTone = "proxy" | "direct" | "upload" | "local" | "reject" | "neutral";

function resolveNodeTone(node: SankeyNode): SemanticTone {
  if (node.riskLevel === "high" || node.policyAction === "reject") return "reject";
  if (node.isOtherBucket) return "neutral";
  if (node.policyAction === "proxy") return "proxy";
  if (node.policyAction === "direct") return "direct";
  if (node.policyAction === "local" || node.category === "localNetwork") return "local";
  if (node.label.includes("环回") || node.label.includes("本机") || node.label.includes("局域网")) {
    return "local";
  }
  if (node.label.includes("TUN") || node.label.includes("代理")) return "proxy";
  if (node.label.includes("直连")) return "direct";
  if (node.txBps > node.rxBps * 1.6 && node.txBps > 32_000) return "upload";
  if (node.category === "devAndAi") return "proxy";
  if (node.category === "adsAndTrackers" || node.category === "unknownOutbound") return "upload";
  return "proxy";
}

function toneCssVars(tone: SemanticTone): { accent: string; soft: string } {
  switch (tone) {
    case "reject":
      return { accent: "var(--flow-reject)", soft: "var(--accent-reject-soft)" };
    case "direct":
      return { accent: "var(--flow-direct)", soft: "var(--accent-direct-soft)" };
    case "upload":
      return { accent: "var(--flow-tx-base)", soft: "var(--accent-tx-soft)" };
    case "local":
      return { accent: "var(--flow-local)", soft: "var(--accent-local-soft)" };
    case "neutral":
      return { accent: "var(--text-muted)", soft: "var(--bg-hover)" };
    default:
      return { accent: "var(--flow-rx-base)", soft: "var(--accent-rx-soft)" };
  }
}

interface LinkPalette {
  stops: [number, string][];
  edgeStroke: string;
  cometTail: string;
  cometHead: string;
  cometGlow: string;
}

function getLinkPalette(
  link: SankeyLink,
  isDark: boolean,
  alpha: number,
  edgeAlpha: number,
  isIdle: boolean
): LinkPalette {
  if (isIdle) {
    const idleRgb = isDark ? "148, 163, 184" : "100, 116, 139";
    return {
      stops: [
        [0, `rgba(${idleRgb}, ${alpha * 0.65})`],
        [1, `rgba(${idleRgb}, ${alpha * 0.65})`],
      ],
      edgeStroke: `rgba(${idleRgb}, ${edgeAlpha * 0.55})`,
      cometTail: `rgba(${idleRgb}, 0)`,
      cometHead: `rgba(${idleRgb}, 0.85)`,
      cometGlow: `rgba(${idleRgb}, 0.2)`,
    };
  }

  const isHighRisk = link.riskLevel === "high" || link.policyAction === "reject";
  const isLocal = link.policyAction === "local";
  const isUpload = !isLocal && link.txBps > link.rxBps * 1.6 && link.txBps > 32_000;
  const isDirect = link.policyAction === "direct";
  const isBidi = !isLocal && link.rxBps > 50_000 && link.txBps > 50_000;

  if (isDark) {
    if (isHighRisk) {
      return {
        stops: [
          [0, `rgba(244, 63, 94, ${alpha})`],
          [1, `rgba(251, 113, 133, ${Math.min(1, alpha * 1.08)})`],
        ],
        edgeStroke: `rgba(251, 113, 133, ${edgeAlpha})`,
        cometTail: "rgba(244, 63, 94, 0)",
        cometHead: "rgba(255, 228, 230, 0.96)",
        cometGlow: "rgba(251, 113, 133, 0.6)",
      };
    }
    if (isUpload) {
      return {
        stops: [
          [0, `rgba(249, 115, 22, ${alpha})`],
          [1, `rgba(251, 146, 60, ${alpha})`],
        ],
        edgeStroke: `rgba(253, 186, 116, ${edgeAlpha})`,
        cometTail: "rgba(249, 115, 22, 0)",
        cometHead: "rgba(255, 237, 213, 0.96)",
        cometGlow: "rgba(251, 146, 60, 0.55)",
      };
    }
    if (isLocal) {
      return {
        stops: [
          [0, `rgba(148, 163, 184, ${alpha * 0.9})`],
          [1, `rgba(100, 116, 139, ${alpha * 0.9})`],
        ],
        edgeStroke: `rgba(203, 213, 225, ${edgeAlpha * 0.75})`,
        cometTail: "rgba(148, 163, 184, 0)",
        cometHead: "rgba(241, 245, 249, 0.92)",
        cometGlow: "rgba(148, 163, 184, 0.45)",
      };
    }
    if (isDirect) {
      return {
        stops: [
          [0, `rgba(16, 185, 129, ${alpha})`],
          [1, `rgba(45, 212, 191, ${alpha})`],
        ],
        edgeStroke: `rgba(94, 234, 212, ${edgeAlpha})`,
        cometTail: "rgba(16, 185, 129, 0)",
        cometHead: "rgba(204, 251, 241, 0.96)",
        cometGlow: "rgba(45, 212, 191, 0.55)",
      };
    }
    if (isBidi) {
      return {
        stops: [
          [0, `rgba(59, 130, 246, ${alpha})`],
          [0.5, `rgba(139, 92, 246, ${alpha})`],
          [1, `rgba(34, 211, 238, ${alpha})`],
        ],
        edgeStroke: `rgba(167, 139, 250, ${edgeAlpha})`,
        cometTail: "rgba(139, 92, 246, 0)",
        cometHead: "rgba(237, 233, 254, 0.96)",
        cometGlow: "rgba(139, 92, 246, 0.55)",
      };
    }
    return {
      stops: [
        [0, `rgba(59, 130, 246, ${alpha})`],
        [1, `rgba(56, 189, 248, ${alpha})`],
      ],
      edgeStroke: `rgba(125, 211, 252, ${edgeAlpha})`,
      cometTail: "rgba(59, 130, 246, 0)",
      cometHead: "rgba(224, 242, 254, 0.98)",
      cometGlow: "rgba(56, 189, 248, 0.6)",
    };
  }

  // Precision Ceramic Light Optical Ribbon Palette (crisp, airy, never muddy)
  if (isHighRisk) {
    return {
      stops: [
        [0, `rgba(225, 29, 72, ${alpha})`],
        [1, `rgba(244, 63, 94, ${alpha * 0.92})`],
      ],
      edgeStroke: `rgba(225, 29, 72, ${edgeAlpha})`,
      cometTail: "rgba(225, 29, 72, 0)",
      cometHead: "#BE123C",
      cometGlow: "rgba(244, 63, 94, 0.42)",
    };
  }
  if (isUpload) {
    return {
      stops: [
        [0, `rgba(234, 88, 12, ${alpha})`],
        [1, `rgba(249, 115, 22, ${alpha * 0.9})`],
      ],
      edgeStroke: `rgba(234, 88, 12, ${edgeAlpha})`,
      cometTail: "rgba(234, 88, 12, 0)",
      cometHead: "#C2410C",
      cometGlow: "rgba(249, 115, 22, 0.4)",
    };
  }
  if (isLocal) {
    return {
      stops: [
        [0, `rgba(100, 116, 139, ${alpha * 0.85})`],
        [1, `rgba(148, 163, 184, ${alpha * 0.78})`],
      ],
      edgeStroke: `rgba(100, 116, 139, ${edgeAlpha * 0.85})`,
      cometTail: "rgba(100, 116, 139, 0)",
      cometHead: "#475569",
      cometGlow: "rgba(100, 116, 139, 0.3)",
    };
  }
  if (isDirect) {
    return {
      stops: [
        [0, `rgba(13, 148, 136, ${alpha})`],
        [1, `rgba(16, 185, 129, ${alpha * 0.88})`],
      ],
      edgeStroke: `rgba(5, 150, 105, ${edgeAlpha})`,
      cometTail: "rgba(5, 150, 105, 0)",
      cometHead: "#047857",
      cometGlow: "rgba(16, 185, 129, 0.42)",
    };
  }
  if (isBidi) {
    return {
      stops: [
        [0, `rgba(37, 99, 235, ${alpha})`],
        [0.5, `rgba(124, 58, 237, ${alpha})`],
        [1, `rgba(14, 165, 233, ${alpha * 0.92})`],
      ],
      edgeStroke: `rgba(109, 40, 217, ${edgeAlpha})`,
      cometTail: "rgba(109, 40, 217, 0)",
      cometHead: "#5B21B6",
      cometGlow: "rgba(124, 58, 237, 0.42)",
    };
  }
  return {
    stops: [
      [0, `rgba(37, 99, 235, ${alpha})`],
      [1, `rgba(14, 165, 233, ${alpha * 0.9})`],
    ],
    edgeStroke: `rgba(37, 99, 235, ${edgeAlpha})`,
    cometTail: "rgba(37, 99, 235, 0)",
    cometHead: "#1D4ED8",
    cometGlow: "rgba(14, 165, 233, 0.45)",
  };
}

function NodeGlyph({ column, node }: { column: SankeyColumn; node: SankeyNode }) {
  const iconProps = { size: 14, strokeWidth: 1.85, style: { flexShrink: 0 } };
  if (node.isOtherBucket) {
    return <Layers {...iconProps} />;
  }
  if (column === "app") {
    return <AppIcon iconKey={node.iconKey} size={14} />;
  }
  if (column === "channel") {
    if (node.policyAction === "reject") return <Ban {...iconProps} />;
    if (node.policyAction === "proxy" || node.label.includes("TUN") || node.label.includes("代理")) {
      return <Waypoints {...iconProps} />;
    }
    if (node.policyAction === "local" || node.label.includes("环回") || node.label.includes("局域网")) {
      return <Laptop {...iconProps} />;
    }
    return <Wifi {...iconProps} />;
  }
  if (column === "service") {
    switch (node.category) {
      case "devAndAi":
        return <Sparkles {...iconProps} />;
      case "localNetwork":
        return <Server {...iconProps} />;
      case "cloudStorage":
        return <Cloud {...iconProps} />;
      case "messagingSocial":
        return <MessageSquare {...iconProps} />;
      case "mediaStreaming":
        return <Radio {...iconProps} />;
      case "systemTelemetry":
        return <Activity {...iconProps} />;
      case "adsAndTrackers":
      case "unknownOutbound":
        return <Shield {...iconProps} />;
      default:
        return <Globe {...iconProps} />;
    }
  }
  // column === "region"
  if (node.riskLevel === "high") return <AlertTriangle {...iconProps} />;
  if (node.label.includes("本机") || node.label.includes("局域网")) return <Home {...iconProps} />;
  if (node.subtitle && node.subtitle !== "Local") return <MapPin {...iconProps} />;
  return <Globe2 {...iconProps} />;
}

interface HoveredLinkState {
  link: SankeyLink;
  x: number;
  y: number;
  stageW: number;
  stageH: number;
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
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const nodeElemsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const prevFlipRef = useRef<Flip.FlipState | null>(null);
  const latestRibbonsRef = useRef<RibbonGeometry[]>([]);

  const [metricMode, setMetricMode] = useState<"rate" | "bytes">("rate");
  const [hideIdle, setHideIdle] = useState(false);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);
  const [hoveredLink, setHoveredLink] = useState<HoveredLinkState | null>(null);

  // Filter out 0 B/s idle nodes & links when "仅看活跃" is toggled on
  const effectiveGraph = useMemo<SankeyGraph>(() => {
    if (!hideIdle || metricMode !== "rate") return graph;
    const activeNodes = graph.nodes.filter((n) => n.rxBps + n.txBps > 0);
    if (activeNodes.length === 0) return graph;
    const liveIds = new Set(activeNodes.map((n) => n.id));
    const activeLinks = graph.links.filter(
      (l) => liveIds.has(l.source) && liveIds.has(l.target) && l.rxBps + l.txBps > 0
    );
    return { nodes: activeNodes, links: activeLinks };
  }, [graph, hideIdle, metricMode]);

  const nodeMap = useMemo(() => {
    const m = new Map<string, SankeyNode>();
    for (const n of effectiveGraph.nodes) m.set(n.id, n);
    return m;
  }, [effectiveGraph.nodes]);

  const { columnsData, columnTotals } = useMemo(() => {
    const map: Record<SankeyColumn, SankeyNode[]> = {
      app: [],
      channel: [],
      service: [],
      region: [],
    };
    const totals: Record<SankeyColumn, number> = {
      app: 0,
      channel: 0,
      service: 0,
      region: 0,
    };
    for (const node of effectiveGraph.nodes) {
      map[node.column]?.push(node);
      totals[node.column] +=
        metricMode === "rate" ? node.rxBps + node.txBps : node.totalBytes;
    }
    return { columnsData: map, columnTotals: totals };
  }, [effectiveGraph.nodes, metricMode]);

  // Persistent refs so the single Canvas rAF loop NEVER tears down or resets phases every 500ms
  const graphRef = useRef<SankeyGraph>(effectiveGraph);
  const metricModeRef = useRef<"rate" | "bytes">(metricMode);
  const connectedNodesRef = useRef<Set<string> | null>(null);
  const connectedLinksRef = useRef<Set<string> | null>(null);
  const focusedLinkIdRef = useRef<string | null>(null);
  const themeRef = useRef<"dark" | "light">(theme);
  const motionModeRef = useRef<MotionMode>(motionMode);
  const reducedMotionRef = useRef<boolean>(false);

  // Per-link smooth interpolation state
  const linkWidthsRef = useRef<Map<string, number>>(new Map());
  const linkAlphasRef = useRef<Map<string, number>>(new Map());
  const linkPhasesRef = useRef<Map<string, number>>(new Map());
  const dampedMaxWeightRef = useRef<number>(1024);

  const rafIdRef = useRef<number>(0);
  const lastTsRef = useRef<number>(0);

  const orderSignature = useMemo(
    () => effectiveGraph.nodes.map((n) => n.id).join("|"),
    [effectiveGraph.nodes]
  );

  // GSAP Flip damped reordering (honors prefers-reduced-motion & minimal mode)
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
            duration: 0.26,
            ease: "power2.out",
            simple: true,
            prune: true,
          });
        }
        const nodes = canvasHostRef.current?.querySelectorAll(".fl-sankey-node");
        if (nodes && nodes.length > 0) {
          prevFlipRef.current = Flip.getState(nodes);
        }
      });
      return () => mm.revert();
    },
    { scope: canvasHostRef, dependencies: [orderSignature, motionMode] }
  );

  // Compute strictly directional end-to-end reachability (upstream-only + downstream-only)
  // so hovering one node/ribbon traces ONLY its true route instead of bouncing sideways across the whole graph.
  const focusNodeId = hoveredNodeId ?? activeNodeId;
  const hoveredLinkId = hoveredLink?.link.id ?? null;

  const { connectedNodes, connectedLinks } = useMemo(() => {
    if (!hoveredLink && !focusNodeId) {
      return { connectedNodes: null, connectedLinks: null };
    }

    const forwardNodes = new Set<string>();
    const backwardNodes = new Set<string>();
    const litLinks = new Set<string>();

    if (hoveredLink) {
      backwardNodes.add(hoveredLink.link.source);
      forwardNodes.add(hoveredLink.link.target);
      litLinks.add(hoveredLink.link.id);
    } else if (focusNodeId) {
      forwardNodes.add(focusNodeId);
      backwardNodes.add(focusNodeId);
    }

    // Downstream pass (strictly left -> right)
    for (let pass = 0; pass < 3; pass++) {
      for (const link of effectiveGraph.links) {
        if (forwardNodes.has(link.source)) {
          forwardNodes.add(link.target);
          litLinks.add(link.id);
        }
      }
    }

    // Upstream pass (strictly right -> left)
    for (let pass = 0; pass < 3; pass++) {
      for (const link of effectiveGraph.links) {
        if (backwardNodes.has(link.target)) {
          backwardNodes.add(link.source);
          litLinks.add(link.id);
        }
      }
    }

    const unionNodes = new Set<string>([...forwardNodes, ...backwardNodes]);
    return { connectedNodes: unionNodes, connectedLinks: litLinks };
  }, [focusNodeId, hoveredLink, effectiveGraph.links]);

  const drawFrame = useCallback((now: number, staticOnly: boolean) => {
    const container = canvasHostRef.current;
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
    const curConnectedLinks = connectedLinksRef.current;
    const curHoveredLinkId = focusedLinkIdRef.current;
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

    if (curGraph.links.length === 0) {
      latestRibbonsRef.current = [];
      return;
    }

    const rects = new Map<string, SankeyNodeRect>();
    nodeElemsRef.current.forEach((el, id) => {
      if (!el || !el.isConnected) return;
      const r = el.getBoundingClientRect();
      rects.set(id, {
        left: r.left - stageRect.left,
        right: r.right - stageRect.left,
        top: r.top - stageRect.top,
        bottom: r.bottom - stageRect.top,
        centerY: r.top - stageRect.top + r.height * 0.5,
        height: r.height,
      });
    });

    const getWeight = (l: SankeyLink) =>
      curMetricMode === "rate" ? l.rxBps + l.txBps : l.totalBytes;

    let targetMaxWeight = 1;
    for (let i = 0; i < curGraph.links.length; i++) {
      const w = getWeight(curGraph.links[i]);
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
    const alphaLerp = isMinimal ? 1 : Math.min(1, dt * 13);

    // Smooth per-link desired ribbon thickness
    for (let i = 0; i < curGraph.links.length; i++) {
      const link = curGraph.links[i];
      const weight = getWeight(link);
      const isIdle = weight <= 0;
      const ratio = Math.min(1, Math.max(0, weight / maxWeight));
      const targetThickness = isIdle ? 1.4 : 2.6 + Math.pow(ratio, 0.56) * 16.4;
      const prevW = linkWidthsRef.current.get(link.id);
      const nextW =
        prevW === undefined ? targetThickness : prevW + (targetThickness - prevW) * widthLerp;
      linkWidthsRef.current.set(link.id, nextW);
    }

    // Prune stale cached link ids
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

    const ribbons = computeRibbonGeometries(
      curGraph.links,
      rects,
      getWeight,
      maxWeight,
      linkWidthsRef.current
    );
    latestRibbonsRef.current = ribbons;

    // Sort draw order: idle & dimmed ribbons first, active & focused ribbons cleanly on top
    const drawOrder = ribbons.slice().sort((a, b) => {
      const aExact = a.link.id === curHoveredLinkId ? 2 : 0;
      const bExact = b.link.id === curHoveredLinkId ? 2 : 0;
      if (aExact !== bExact) return aExact - bExact;
      const aHi = !curConnectedLinks || curConnectedLinks.has(a.link.id) ? 1 : 0;
      const bHi = !curConnectedLinks || curConnectedLinks.has(b.link.id) ? 1 : 0;
      if (aHi !== bHi) return aHi - bHi;
      return a.weight - b.weight;
    });

    interface CometJob {
      ribbon: RibbonGeometry;
      phase: number;
      count: number;
      palette: LinkPalette;
      boost: boolean;
    }
    const cometJobs: CometJob[] = [];

    // Pass 1: Stacked Filled Optical Bezier Ribbons
    ctx.globalCompositeOperation = isDark ? "screen" : "source-over";

    for (let i = 0; i < drawOrder.length; i++) {
      const r = drawOrder[i];
      const link = r.link;
      const isExactHover = link.id === curHoveredLinkId;
      const hasFocus = curConnectedLinks !== null;
      const isHighlighted = !hasFocus || curConnectedLinks.has(link.id);

      let targetAlpha: number;
      if (isExactHover) {
        targetAlpha = isDark ? 0.62 : 0.44;
      } else if (hasFocus) {
        if (isHighlighted) {
          targetAlpha = r.isIdle ? (isDark ? 0.24 : 0.22) : isDark ? 0.48 : 0.34;
        } else {
          targetAlpha = isDark ? 0.05 : 0.04;
        }
      } else {
        targetAlpha = r.isIdle
          ? isDark
            ? 0.14
            : 0.16
          : isDark
            ? 0.22 + r.ratio * 0.2
            : 0.14 + r.ratio * 0.17;
      }

      const prevA = linkAlphasRef.current.get(link.id);
      const alpha = prevA === undefined ? targetAlpha : prevA + (targetAlpha - prevA) * alphaLerp;
      linkAlphasRef.current.set(link.id, alpha);

      const edgeAlpha = isExactHover
        ? 0.92
        : hasFocus && isHighlighted
          ? isDark
            ? 0.68
            : 0.58
          : !hasFocus && !r.isIdle
            ? isDark
              ? 0.34
              : 0.28
            : 0;

      const palette = getLinkPalette(link, isDark, alpha, edgeAlpha, r.isIdle);
      const grad = ctx.createLinearGradient(r.x0, r.y0Mid, r.x1, r.y1Mid);
      for (let s = 0; s < palette.stops.length; s++) {
        grad.addColorStop(palette.stops[s][0], palette.stops[s][1]);
      }

      // Filled tapered ribbon polygon (zero single-point pinching, flush node edge attachment)
      ctx.beginPath();
      ctx.moveTo(r.x0, r.y0Top);
      ctx.bezierCurveTo(r.cx0, r.y0Top, r.cx1, r.y1Top, r.x1, r.y1Top);
      ctx.lineTo(r.x1, r.y1Bot);
      ctx.bezierCurveTo(r.cx1, r.y1Bot, r.cx0, r.y0Bot, r.x0, r.y0Bot);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // Delicate optical edge contour lines on active/focused ribbons
      if (edgeAlpha > 0.05) {
        ctx.beginPath();
        ctx.moveTo(r.x0, r.y0Top);
        ctx.bezierCurveTo(r.cx0, r.y0Top, r.cx1, r.y1Top, r.x1, r.y1Top);
        if (r.midThickness >= 2.2) {
          ctx.moveTo(r.x0, r.y0Bot);
          ctx.bezierCurveTo(r.cx0, r.y0Bot, r.cx1, r.y1Bot, r.x1, r.y1Bot);
        }
        ctx.strokeStyle = palette.edgeStroke;
        ctx.lineWidth = isExactHover ? 1.2 : 0.75;
        ctx.stroke();
      }

      // Schedule sleek fiber-optic light comets only on genuinely active highlighted streams
      const activeRate = link.rxBps + link.txBps;
      if (!isMinimal && activeRate > 512 && isHighlighted) {
        const speed = gsap.utils.clamp(
          0.16,
          0.78,
          gsap.utils.mapRange(512, 4_000_000, 0.18, 0.72, activeRate)
        );
        const prevPhase = linkPhasesRef.current.get(link.id) ?? hashSeed(link.id);
        const nextPhase = (prevPhase + dt * speed) % 1;
        linkPhasesRef.current.set(link.id, nextPhase);

        const count = isExactHover
          ? 3
          : activeRate > 800_000 || (hasFocus && isHighlighted)
            ? 2
            : 1;
        cometJobs.push({
          ribbon: r,
          phase: nextPhase,
          count,
          palette,
          boost: isExactHover || (hasFocus && isHighlighted),
        });
      }
    }

    // Pass 2: Tangent-Aligned Fiber-Optic Comets (silky fade-in/out at port edges)
    if (cometJobs.length > 0) {
      ctx.globalCompositeOperation = isDark ? "lighter" : "source-over";
      for (let j = 0; j < cometJobs.length; j++) {
        const job = cometJobs[j];
        const r = job.ribbon;
        const cometLen = Math.min(20, Math.max(9, (r.x1 - r.x0) * 0.12));
        const halfW = Math.max(1.05, Math.min(2.1, r.midThickness * 0.18));

        for (let p = 0; p < job.count; p++) {
          const t = (job.phase + p / job.count) % 1;
          const fade = Math.min(1, t / 0.12, (1 - t) / 0.12);
          if (fade <= 0.02) continue;

          const sample = sampleCubicWithTangent(
            r.x0,
            r.y0Mid,
            r.cx0,
            r.y0Mid,
            r.cx1,
            r.y1Mid,
            r.x1,
            r.y1Mid,
            t
          );

          ctx.save();
          ctx.translate(sample.x, sample.y);
          ctx.rotate(sample.angle);
          ctx.globalAlpha = fade * (job.boost ? 0.95 : 0.78);

          // Elongated tapered comet streak pointing right along tangent
          const streakGrad = ctx.createLinearGradient(-cometLen, 0, 2, 0);
          streakGrad.addColorStop(0, job.palette.cometTail);
          streakGrad.addColorStop(0.68, job.palette.cometGlow);
          streakGrad.addColorStop(1, job.palette.cometHead);

          ctx.beginPath();
          ctx.moveTo(-cometLen, 0);
          ctx.quadraticCurveTo(-cometLen * 0.25, -halfW, 1.5, 0);
          ctx.quadraticCurveTo(-cometLen * 0.25, halfW, -cometLen, 0);
          ctx.closePath();
          ctx.fillStyle = streakGrad;
          ctx.fill();

          // Micro pinpoint luminous tip
          ctx.beginPath();
          ctx.arc(0.8, 0, Math.max(1.1, halfW * 0.75), 0, Math.PI * 2);
          ctx.fillStyle = isDark ? "rgba(255,255,255,0.95)" : job.palette.cometHead;
          ctx.fill();

          ctx.restore();
        }
      }
      ctx.globalAlpha = 1;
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
    graphRef.current = effectiveGraph;
    metricModeRef.current = metricMode;
    connectedNodesRef.current = connectedNodes;
    connectedLinksRef.current = connectedLinks;
    focusedLinkIdRef.current = hoveredLinkId;
    themeRef.current = theme;
    motionModeRef.current = motionMode;

    ensureLoopOrStaticDraw();
  }, [
    effectiveGraph,
    metricMode,
    connectedNodes,
    connectedLinks,
    hoveredLinkId,
    theme,
    motionMode,
    ensureLoopOrStaticDraw,
  ]);

  const hasNodes = effectiveGraph.nodes.length > 0;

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

  useEffect(() => {
    if (!hasNodes) return;
    const el = canvasHostRef.current;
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

  const handleStageMouseMove = (e: ReactMouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest(".fl-sankey-node")) {
      if (hoveredLink) setHoveredLink(null);
      return;
    }
    const host = canvasHostRef.current;
    if (!host) return;
    const rect = host.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const hit = hitTestRibbon(mx, my, latestRibbonsRef.current);
    if (hit) {
      setHoveredLink({
        link: hit.link,
        x: mx,
        y: my,
        stageW: rect.width,
        stageH: rect.height,
      });
    } else if (hoveredLink) {
      setHoveredLink(null);
    }
  };

  const handleStageClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest(".fl-sankey-node")) return;
    if (hoveredLink) {
      const link = hoveredLink.link;
      setActiveNodeId(link.source);
      const srcNode = nodeMap.get(link.source);
      if (srcNode?.column === "app" && !srcNode.isOtherBucket) {
        onFilterProcess(srcNode.subtitle || srcNode.label);
      }
      const matchedLog =
        logs.find((l) => l.id === link.sampleFlowId) ||
        logs.find(
          (l) =>
            srcNode &&
            (l.process.displayName === srcNode.label ||
              l.serviceName === srcNode.label ||
              l.routeChannel === srcNode.label)
        );
      if (matchedLog) onSelectFlow(matchedLog);
      return;
    }
    // Clicking empty stage background clears pinned focus
    if (activeNodeId) {
      setActiveNodeId(null);
      onFilterProcess(null);
    }
  };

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

  const hoveredSrcNode = hoveredLink ? nodeMap.get(hoveredLink.link.source) : null;
  const hoveredDstNode = hoveredLink ? nodeMap.get(hoveredLink.link.target) : null;
  const hoveredPolicy = hoveredLink
    ? policyLabel(hoveredLink.link.policyAction as PolicyAction)
    : null;

  return (
    <section
      aria-label="四段式动态流向河主画布"
      className="fl-view-enter"
      style={{
        flex: 1,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        padding: "10px 16px 10px",
        gap: 10,
        overflow: "hidden",
      }}
    >
      {/* Clean Compact Lens Header Bar */}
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
        <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap", minWidth: 0 }}>
          <h1 style={{ margin: 0, fontSize: 15, fontWeight: 650, letterSpacing: "-0.02em" }}>
            实时流量走向河
          </h1>

          {/* Semantic Color Legend (Zero decorative middle dots) */}
          <div
            className="hidden lg:flex"
            aria-label="流向语义图例"
            style={{
              alignItems: "center",
              gap: 12,
              fontSize: 12,
              color: "var(--text-secondary)",
            }}
          >
            {LEGEND_ITEMS.map((item) => (
              <span
                key={item.label}
                style={{ display: "inline-flex", alignItems: "center", gap: 5, whiteSpace: "nowrap" }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: 8,
                    height: 3.5,
                    borderRadius: 2,
                    background: item.colorVar,
                    flexShrink: 0,
                  }}
                />
                {item.label}
              </span>
            ))}
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
          {metricMode === "rate" && (
            <button
              type="button"
              className="fl-btn"
              aria-pressed={hideIdle}
              onClick={() => setHideIdle((v) => !v)}
              style={{
                height: 30,
                fontSize: 12,
                borderColor: hideIdle ? "var(--flow-rx-base)" : undefined,
                color: hideIdle ? "var(--flow-rx-base)" : "var(--text-secondary)",
                background: hideIdle ? "var(--accent-rx-soft)" : undefined,
              }}
              title="隐藏当前速率为 0 B/s 的静默连接节点"
            >
              {hideIdle ? "仅看活跃" : "隐藏零速"}
            </button>
          )}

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
              className="fl-btn fl-btn-primary"
              style={{ height: 30, fontSize: 12 }}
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

      {/* Optical Precision 4-Column Sankey Stage */}
      <div
        ref={stageRef}
        className="fl-sankey-stage"
        style={{
          position: "relative",
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          overflowX: "auto",
          borderRadius: "var(--radius-outer)",
          border: "1px solid var(--border-subtle)",
          boxShadow: "var(--specular-top), var(--shadow-surface)",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {effectiveGraph.nodes.length === 0 ? (
          <div
            style={{
              flex: 1,
              minHeight: 280,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              color: "var(--text-secondary)",
              gap: 8,
            }}
          >
            <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text-primary)" }}>
              当前暂无活跃网络流
            </div>
            <div style={{ fontSize: 12.5 }}>
              打开网页或切换顶栏「全场景演示」查看四段流向与代理链路
            </div>
          </div>
        ) : (
          <div
            className="fl-sankey-inner"
            style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              minHeight: "100%",
              minWidth: 940,
            }}
          >
            {/* Pinned 4-Stage Column Header Strip aligned with the 4 node columns */}
            <div className="fl-sankey-header-bar">
              {COLUMNS.map((col, idx) => {
                const count = columnsData[col.id].length;
                const colTotal = columnTotals[col.id];
                const totalText =
                  metricMode === "rate"
                    ? formatRate(colTotal, rateUnit)
                    : formatBytes(colTotal);
                return (
                  <div
                    key={col.id}
                    className="fl-sankey-col-header-wrap"
                    style={{ display: "contents" }}
                  >
                    <div className="fl-sankey-col-header">
                      <span
                        style={{
                          fontSize: 12,
                          fontWeight: 650,
                          color: "var(--text-primary)",
                          letterSpacing: "-0.01em",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        {col.title}
                        <span
                          className="tabular"
                          style={{
                            fontSize: 11,
                            fontWeight: 500,
                            color: "var(--text-muted)",
                          }}
                        >
                          {count}
                        </span>
                      </span>
                      {colTotal > 0 && (
                        <span
                          className="tabular"
                          style={{
                            fontSize: 11.5,
                            color: "var(--text-secondary)",
                            fontWeight: 600,
                          }}
                        >
                          {totalText}
                        </span>
                      )}
                    </div>
                    {idx < COLUMNS.length - 1 && (
                      <div className="fl-sankey-gutter-arrow" aria-hidden="true">
                        <span className="fl-sankey-gutter-line" />
                        <ChevronRight size={13} strokeWidth={1.8} />
                        <span className="fl-sankey-gutter-line" />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Interactive Canvas + Wide-River 4-Column Node Stage */}
            <div
              ref={canvasHostRef}
              className="fl-sankey-canvas-host"
              onMouseMove={handleStageMouseMove}
              onMouseLeave={() => setHoveredLink(null)}
              onClick={handleStageClick}
              style={{
                cursor: hoveredLink ? "pointer" : "default",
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

              <div className="fl-sankey-columns">
                {COLUMNS.map((col) => {
                  const colNodes = columnsData[col.id];
                  const colTotal = Math.max(1, columnTotals[col.id]);
                  const isSparseCol = colNodes.length > 0 && colNodes.length <= 4;

                  return (
                    <div
                      key={col.id}
                      className="fl-sankey-col"
                      data-sparse={isSparseCol ? "true" : undefined}
                    >
                      {colNodes.map((node) => {
                        const dimmed = connectedNodes !== null && !connectedNodes.has(node.id);
                        const isHovered = hoveredNodeId === node.id;
                        const selected =
                          activeNodeId === node.id ||
                          (selectedFlowId !== null && node.sampleFlowId === selectedFlowId);
                        const nodeValue =
                          metricMode === "rate" ? node.rxBps + node.txBps : node.totalBytes;
                        const isIdle = nodeValue <= 0;
                        const sharePct =
                          columnTotals[col.id] > 0
                            ? Math.min(100, Math.round((nodeValue / colTotal) * 100))
                            : 0;
                        const metricText =
                          metricMode === "rate"
                            ? formatRate(nodeValue, rateUnit)
                            : formatBytes(nodeValue);

                        const tone = resolveNodeTone(node);
                        const { accent, soft } = toneCssVars(tone);
                        const titleText = displayNodeLabel(node);
                        const subtitleText =
                          node.subtitle || `${node.activeFlows} 条活跃连接`;

                        return (
                          <button
                            key={node.id}
                            type="button"
                            className="fl-sankey-node"
                            data-selected={selected ? "true" : undefined}
                            data-hovered={isHovered ? "true" : undefined}
                            data-idle={isIdle ? "true" : undefined}
                            data-dimmed={dimmed ? "true" : undefined}
                            ref={(el) => {
                              if (el) nodeElemsRef.current.set(node.id, el);
                              else nodeElemsRef.current.delete(node.id);
                            }}
                            onMouseEnter={() => {
                              setHoveredLink(null);
                              setHoveredNodeId(node.id);
                            }}
                            onMouseLeave={() => setHoveredNodeId(null)}
                            onClick={() => handleNodeClick(node)}
                            style={{
                              ["--node-accent" as string]: accent,
                              ["--node-soft" as string]: soft,
                            }}
                          >
                            {/* Left docking port micro-anchor for columns 2..4 */}
                            {col.id !== "app" && (
                              <span
                                className="fl-sankey-port fl-sankey-port-left"
                                aria-hidden="true"
                              />
                            )}

                            {/* Semantic Icon Well */}
                            <span
                              className="fl-sankey-icon-well"
                              aria-hidden="true"
                              style={{
                                background: isIdle ? "var(--bg-elevated)" : soft,
                                color: isIdle ? "var(--text-muted)" : accent,
                              }}
                            >
                              <NodeGlyph column={col.id} node={node} />
                            </span>

                            {/* Compact Dual-Line Telemetry Readout */}
                            <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "baseline",
                                  justifyContent: "space-between",
                                  gap: 6,
                                  minWidth: 0,
                                }}
                              >
                                <span
                                  style={{
                                    fontSize: 12.5,
                                    fontWeight: 600,
                                    lineHeight: 1.25,
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                    color:
                                      node.riskLevel === "high"
                                        ? "var(--flow-reject)"
                                        : isIdle
                                          ? "var(--text-secondary)"
                                          : "var(--text-primary)",
                                  }}
                                  title={titleText}
                                >
                                  {titleText}
                                </span>
                                <span
                                  className="tabular"
                                  style={{
                                    flexShrink: 0,
                                    fontSize: 12,
                                    fontWeight: isIdle ? 500 : 650,
                                    lineHeight: 1.2,
                                    color: isIdle
                                      ? "var(--text-muted)"
                                      : node.riskLevel === "high"
                                        ? "var(--flow-reject)"
                                        : "var(--text-primary)",
                                  }}
                                >
                                  {metricText}
                                </span>
                              </div>

                              <div
                                className="tabular"
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 6,
                                  fontSize: 11.5,
                                  lineHeight: 1.2,
                                  color: "var(--text-muted)",
                                  minWidth: 0,
                                }}
                              >
                                <span
                                  className={col.id === "app" && !node.isOtherBucket ? "mono" : undefined}
                                  style={{
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                    fontSize: col.id === "app" && !node.isOtherBucket ? 11 : 11.5,
                                  }}
                                  title={subtitleText}
                                >
                                  {subtitleText}
                                </span>
                                {!isIdle && sharePct >= 1 && (
                                  <span
                                    style={{
                                      flexShrink: 0,
                                      fontSize: 11,
                                      fontWeight: 600,
                                      color: accent,
                                    }}
                                  >
                                    {sharePct}%
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Right docking port micro-anchor for columns 1..3 */}
                            {col.id !== "region" && (
                              <span
                                className="fl-sankey-port fl-sankey-port-right"
                                aria-hidden="true"
                              />
                            )}

                            {/* Embedded 2px Proportional Share Hairline */}
                            <span className="fl-sankey-share-track" aria-hidden="true">
                              {!isIdle && sharePct > 0 && (
                                <span
                                  className="fl-sankey-share-fill fl-bar-smooth"
                                  style={{
                                    width: `${Math.max(4, sharePct)}%`,
                                    background: accent,
                                  }}
                                />
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>

              {/* Interactive Optical Ribbon Hover Tooltip */}
              {hoveredLink && hoveredSrcNode && hoveredDstNode && hoveredPolicy && (
                <div
                  className="fl-sankey-tooltip tabular"
                  style={{
                    left: Math.min(
                      Math.max(12, hoveredLink.x + 14),
                      Math.max(12, hoveredLink.stageW - 256)
                    ),
                    top: Math.min(
                      Math.max(10, hoveredLink.y - 44),
                      Math.max(10, hoveredLink.stageH - 86)
                    ),
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      marginBottom: 4,
                    }}
                  >
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 650,
                        color: "var(--text-primary)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {displayNodeLabel(hoveredSrcNode)} → {displayNodeLabel(hoveredDstNode)}
                    </span>
                    <span
                      style={{
                        flexShrink: 0,
                        fontSize: 11,
                        fontWeight: 650,
                        color: hoveredPolicy.colorVar,
                      }}
                    >
                      {hoveredPolicy.title}
                    </span>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      fontSize: 11.5,
                      color: "var(--text-secondary)",
                    }}
                  >
                    <span style={{ color: "var(--flow-rx-base)", fontWeight: 600 }}>
                      ↓ {formatRate(hoveredLink.link.rxBps, rateUnit)}
                    </span>
                    <span style={{ color: "var(--flow-tx-base)", fontWeight: 600 }}>
                      ↑ {formatRate(hoveredLink.link.txBps, rateUnit)}
                    </span>
                    <span style={{ marginLeft: "auto", color: "var(--text-muted)" }}>
                      累计 {formatBytes(hoveredLink.link.totalBytes)}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
