import {
  Camera,
  Compass,
  Crosshair,
  ExternalLink,
  Globe2,
  Layers,
  Map as MapIcon,
  Pause,
  Play,
  RotateCcw,
  ScrollText,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type {
  GlobeArc,
  MotionMode,
  RateUnit,
  ResolvedTheme,
  TrafficLogEntry,
} from "../types/flowlens";
import { formatRate, policyLabel } from "../utils/format";
import {
  CAMERA_PRESETS,
  getLandFibonacciPoints,
  getWorldCoastlinePolygons,
  haversineKm,
  latLonToGlobeRotation,
  shortestAngleDelta,
  type CameraPreset,
} from "../utils/worldLand";
import {
  GlobalMap2D,
  type GlobalMap2DHandle,
  type GlobeLayerVisibility,
  type MapHoverInfo,
} from "./GlobalMap2D";

interface GlobalGlobeLensProps {
  arcs: GlobeArc[];
  logs: TrafficLogEntry[];
  theme: ResolvedTheme;
  rateUnit?: RateUnit;
  motionMode?: MotionMode;
  onSelectFlow: (entry: TrafficLogEntry) => void;
  onJumpToLogs?: (searchQuery: string) => void;
}

type ViewMode = "3d" | "2d";
type PolicyFilter = "all" | "proxy" | "direct" | "risk";
type SortBy = "rate" | "region" | "app";

interface AnimatedPulse {
  curve: THREE.QuadraticBezierCurve3;
  mesh: THREE.Mesh;
  speed: number;
  offset: number;
}

interface LabelTarget {
  key: string;
  text: string;
  localPos: THREE.Vector3;
  color: string;
  isOrigin?: boolean;
}

const GLOBE_RADIUS = 1.68;
const DEFAULT_PRESET = CAMERA_PRESETS[0];

const DEFAULT_LAYERS: GlobeLayerVisibility = {
  coastlines: true,
  landDots: true,
  graticule: true,
  pulses: true,
  labels: true,
  atmosphere: true,
};

const LAYER_LABELS: { key: keyof GlobeLayerVisibility; label: string }[] = [
  { key: "coastlines", label: "陆地海岸线" },
  { key: "landDots", label: "陆地微粒点阵" },
  { key: "graticule", label: "30° 经纬网格" },
  { key: "pulses", label: "流动数据光粒" },
  { key: "labels", label: "枢纽城市标签" },
  { key: "atmosphere", label: "光学大气晕环" },
];

function latLonToVec3(lat: number, lon: number, radius: number): THREE.Vector3 {
  const phi = ((90 - lat) * Math.PI) / 180;
  const theta = ((lon + 180) * Math.PI) / 180;
  const x = -radius * Math.sin(phi) * Math.cos(theta);
  const z = radius * Math.sin(phi) * Math.sin(theta);
  const y = radius * Math.cos(phi);
  return new THREE.Vector3(x, y, z);
}

function buildArcCurve(
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
  altitudeBoost: number,
  fanIndex: number
): THREE.QuadraticBezierCurve3 {
  const start = latLonToVec3(fromLat, fromLon, GLOBE_RADIUS + 0.012);
  const end = latLonToVec3(toLat, toLon, GLOBE_RADIUS + 0.012);
  const distance = start.distanceTo(end);
  const midDir = start.clone().add(end);
  if (midDir.lengthSq() < 1e-4) {
    midDir.set(0, 1, 0);
  } else {
    midDir.normalize();
  }
  // Subtle lateral fan when multiple routes terminate at the same hub
  if (fanIndex > 0) {
    const axis = start.clone().cross(end);
    if (axis.lengthSq() > 1e-5) {
      axis.normalize();
      const side = fanIndex % 2 === 1 ? 1 : -1;
      const tier = Math.ceil(fanIndex / 2);
      midDir.addScaledVector(axis, side * tier * 0.032).normalize();
    }
  }
  const height =
    GLOBE_RADIUS +
    Math.min(0.96, Math.max(0.16, distance * 0.28) + altitudeBoost + (fanIndex % 4) * 0.045);
  const mid = midDir.multiplyScalar(height);
  return new THREE.QuadraticBezierCurve3(start, mid, end);
}

function buildGraticuleGeometry(radius: number): THREE.BufferGeometry {
  const pts: number[] = [];
  const segs = 72;
  // Parallels every 30 deg
  for (let lat = -60; lat <= 60; lat += 30) {
    for (let i = 0; i < segs; i++) {
      const lon1 = -180 + (i / segs) * 360;
      const lon2 = -180 + ((i + 1) / segs) * 360;
      const a = latLonToVec3(lat, lon1, radius);
      const b = latLonToVec3(lat, lon2, radius);
      pts.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
  }
  // Meridians every 30 deg
  for (let lon = -180; lon < 180; lon += 30) {
    for (let i = 0; i < segs / 2; i++) {
      const lat1 = -78 + (i / (segs / 2)) * 156;
      const lat2 = -78 + ((i + 1) / (segs / 2)) * 156;
      const a = latLonToVec3(lat1, lon, radius);
      const b = latLonToVec3(lat2, lon, radius);
      pts.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  return geo;
}

function buildCoastlinesGeometry(radius: number): THREE.BufferGeometry {
  const pts: number[] = [];
  for (const poly of getWorldCoastlinePolygons()) {
    const ring = poly.ring;
    for (let i = 0; i < ring.length - 1; i++) {
      const [lon1, lat1] = ring[i];
      const [lon2, lat2] = ring[i + 1];
      const a = latLonToVec3(lat1, lon1, radius);
      const b = latLonToVec3(lat2, lon2, radius);
      pts.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  return geo;
}

function createCoreGlobeMaterial(isDark: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uInnerColor: { value: new THREE.Color(isDark ? 0x0f1726 : 0xf1f5fb) },
      uOuterColor: { value: new THREE.Color(isDark ? 0x16243a : 0xdce6f4) },
      uRimColor: { value: new THREE.Color(isDark ? 0x38bdf8 : 0x3b82f6) },
      uRimIntensity: { value: isDark ? 0.34 : 0.2 },
    },
    vertexShader: `
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mvPosition.xyz;
        vNormalView = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform vec3 uInnerColor;
      uniform vec3 uOuterColor;
      uniform vec3 uRimColor;
      uniform float uRimIntensity;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vec3 n = normalize(vNormalView);
        vec3 v = normalize(vViewPos);
        float ndotv = clamp(dot(n, v), 0.0, 1.0);
        float edge = pow(1.0 - ndotv, 2.2);
        vec3 base = mix(uOuterColor, uInnerColor, pow(ndotv, 0.72));
        vec3 col = mix(base, uRimColor, edge * uRimIntensity);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

function createAtmosphereMaterial(isDark: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.BackSide,
    uniforms: {
      uColor: { value: new THREE.Color(isDark ? 0x38bdf8 : 0x60a5fa) },
      uOpacity: { value: isDark ? 0.28 : 0.16 },
    },
    vertexShader: `
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mvPosition.xyz;
        vNormalView = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vec3 n = normalize(vNormalView);
        vec3 v = normalize(vViewPos);
        float rim = pow(clamp(0.68 - dot(n, v), 0.0, 1.0), 2.4);
        gl_FragColor = vec4(uColor, rim * uOpacity);
      }
    `,
  });
}

/**
 * Lazy-loaded FlowLens Global Routes Command Stage (3D Optical Globe + 2D Flat Map).
 * - Initializes WebGLRenderer ONCE per mount/theme/viewMode and incrementally updates `arcsGroup`.
 * - Strictly pauses rAF whenever `document.hidden` is true (0% GPU in background).
 * - Disposes every geometry, material, and WebGL context cleanly on unmount or switch to 2D.
 */
export default function GlobalGlobeLens({
  arcs,
  logs,
  theme,
  rateUnit = "bytes",
  motionMode = "smooth",
  onSelectFlow,
  onJumpToLogs,
}: GlobalGlobeLensProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const labelOverlayRef = useRef<HTMLDivElement | null>(null);
  const map2dRef = useRef<GlobalMap2DHandle | null>(null);

  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const globeGroupRef = useRef<THREE.Group | null>(null);
  const arcsGroupRef = useRef<THREE.Group | null>(null);
  const renderOnceRef = useRef<(() => void) | null>(null);
  const startLoopRef = useRef<(() => void) | null>(null);
  const layerObjectsRef = useRef<{
    coastlines?: THREE.Object3D;
    landDots?: THREE.Object3D;
    graticule?: THREE.Object3D;
    atmosphere?: THREE.Object3D;
  }>({});

  const arcDisposablesRef = useRef<{ dispose: () => void }[]>([]);
  const pickTargetsRef = useRef<THREE.Object3D[]>([]);
  const pulsesRef = useRef<AnimatedPulse[]>([]);
  const labelTargetsRef = useRef<LabelTarget[]>([]);

  const initialRot = latLonToGlobeRotation(DEFAULT_PRESET.lat, DEFAULT_PRESET.lon);
  const flightRef = useRef<{
    active: boolean;
    targetRotX: number;
    targetRotY: number;
    targetCamZ: number;
  }>({
    active: false,
    targetRotX: initialRot.rotX,
    targetRotY: initialRot.rotY,
    targetCamZ: DEFAULT_PRESET.distance,
  });

  const [viewMode, setViewMode] = useState<ViewMode>("3d");
  const [paused, setPaused] = useState(false);
  const [activePreset, setActivePreset] = useState<CameraPreset["id"] | null>("apac");
  const [layers, setLayers] = useState<GlobeLayerVisibility>(DEFAULT_LAYERS);
  const [layerMenuOpen, setLayerMenuOpen] = useState(false);

  const [policyFilter, setPolicyFilter] = useState<PolicyFilter>("all");
  const [activeOnly, setActiveOnly] = useState(false);
  const [selectedCountry, setSelectedCountry] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState<SortBy>("rate");

  const [selectedArcId, setSelectedArcId] = useState<string | null>(null);
  const [hoveredArcId, setHoveredArcId] = useState<string | null>(null);
  const [hoverInfo, setHoverInfo] = useState<MapHoverInfo | null>(null);
  const [showTelemetryCard, setShowTelemetryCard] = useState(true);
  const [exportMsg, setExportMsg] = useState<string | null>(null);

  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const layersRef = useRef(layers);
  layersRef.current = layers;
  const hoveredArcIdRef = useRef(hoveredArcId);
  hoveredArcIdRef.current = hoveredArcId;

  // Filtered and sorted routes for both stage & command sidebar
  const filteredArcs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = arcs.filter((a) => {
      if (policyFilter === "proxy" && a.policyAction !== "proxy") return false;
      if (policyFilter === "direct" && a.policyAction !== "direct") return false;
      if (
        policyFilter === "risk" &&
        a.riskLevel !== "high" &&
        a.riskLevel !== "medium" &&
        a.policyAction !== "reject"
      ) {
        return false;
      }
      if (activeOnly && a.rxBps + a.txBps === 0) return false;
      if (selectedCountry && a.targetCountry !== selectedCountry) return false;
      if (q) {
        const hay = `${a.targetHost} ${a.appName} ${a.serviceName} ${a.targetCountry} ${a.proxyNode ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === "region") {
        return (
          a.targetCountry.localeCompare(b.targetCountry, "zh-CN") ||
          b.rxBps + b.txBps - (a.rxBps + a.txBps)
        );
      }
      if (sortBy === "app") {
        return (
          a.appName.localeCompare(b.appName, "zh-CN") ||
          b.rxBps + b.txBps - (a.rxBps + a.txBps)
        );
      }
      return b.rxBps + b.txBps - (a.rxBps + a.txBps);
    });
  }, [arcs, policyFilter, activeOnly, selectedCountry, searchQuery, sortBy]);

  // Aggregate destination region stats across all current arcs (so user can always click another country)
  const regionStats = useMemo(() => {
    const map = new Map<
      string,
      { country: string; rxBps: number; txBps: number; count: number; lat: number; lon: number }
    >();
    for (const a of arcs) {
      const cur = map.get(a.targetCountry) ?? {
        country: a.targetCountry,
        rxBps: 0,
        txBps: 0,
        count: 0,
        lat: a.targetLat,
        lon: a.targetLon,
      };
      cur.rxBps += a.rxBps;
      cur.txBps += a.txBps;
      cur.count += 1;
      map.set(a.targetCountry, cur);
    }
    const list = Array.from(map.values()).sort(
      (a, b) => b.rxBps + b.txBps - (a.rxBps + a.txBps) || b.count - a.count
    );
    const max = Math.max(1, ...list.map((i) => i.rxBps + i.txBps));
    return { list, max };
  }, [arcs]);

  // Live top-bar telemetry metrics for the globe view
  const stageMetrics = useMemo(() => {
    let rxBps = 0;
    let txBps = 0;
    let proxyCount = 0;
    let directCount = 0;
    let riskCount = 0;
    const countries = new Set<string>();
    for (const a of filteredArcs) {
      rxBps += a.rxBps;
      txBps += a.txBps;
      countries.add(a.targetCountry);
      if (a.policyAction === "proxy") proxyCount += 1;
      if (a.policyAction === "direct") directCount += 1;
      if (a.riskLevel === "high" || a.policyAction === "reject") riskCount += 1;
    }
    const proxyPct =
      filteredArcs.length > 0 ? Math.round((proxyCount / filteredArcs.length) * 100) : 0;
    return {
      routeCount: filteredArcs.length,
      regionCount: countries.size,
      rxBps,
      txBps,
      proxyCount,
      directCount,
      riskCount,
      proxyPct,
    };
  }, [filteredArcs]);

  const selectedArc = useMemo(() => {
    if (!selectedArcId) return null;
    return filteredArcs.find((a) => a.id === selectedArcId) ?? null;
  }, [filteredArcs, selectedArcId]);

  // Display arc for bottom-left telemetry card: explicit selection, or top international route on desktop without dimming others
  const cardArc = useMemo(() => {
    if (selectedArc) return selectedArc;
    const crossBorder = filteredArcs.find(
      (a) => haversineKm(a.originLat, a.originLon, a.targetLat, a.targetLon) > 300
    );
    return crossBorder ?? filteredArcs[0] ?? null;
  }, [selectedArc, filteredArcs]);

  const flyToCoordinate = useCallback(
    (lat: number, lon: number, distance = 4.35) => {
      if (viewMode === "2d") {
        map2dRef.current?.focusCoord(lat, lon, distance < 4.5 ? 2.1 : 1.35);
        return;
      }
      const { rotX, rotY } = latLonToGlobeRotation(lat, lon);
      flightRef.current = {
        active: true,
        targetRotX: rotX,
        targetRotY: rotY,
        targetCamZ: distance,
      };
      startLoopRef.current?.();
    },
    [viewMode]
  );

  const handleSelectPreset = useCallback(
    (preset: CameraPreset) => {
      setActivePreset(preset.id);
      if (viewMode === "2d") {
        if (preset.id === "global") {
          map2dRef.current?.resetView();
        } else {
          map2dRef.current?.focusCoord(preset.lat, preset.lon, 1.85);
        }
        return;
      }
      flyToCoordinate(preset.lat, preset.lon, preset.distance);
    },
    [viewMode, flyToCoordinate]
  );

  const handleZoom = useCallback(
    (delta: number) => {
      if (viewMode === "2d") {
        map2dRef.current?.zoomBy(delta < 0 ? 1.24 : 0.8);
        return;
      }
      const cam = cameraRef.current;
      if (!cam) return;
      const baseZ = flightRef.current.active ? flightRef.current.targetCamZ : cam.position.z;
      const nextZ = Math.max(2.75, Math.min(7.4, baseZ + delta));
      const group = globeGroupRef.current;
      flightRef.current = {
        active: true,
        targetRotX: group ? group.rotation.x : flightRef.current.targetRotX,
        targetRotY: group ? group.rotation.y : flightRef.current.targetRotY,
        targetCamZ: nextZ,
      };
      startLoopRef.current?.();
    },
    [viewMode]
  );

  const handleResetView = useCallback(() => {
    setSelectedCountry(null);
    setPolicyFilter("all");
    setActiveOnly(false);
    setSearchQuery("");
    handleSelectPreset(DEFAULT_PRESET);
  }, [handleSelectPreset]);

  const handleFocusArc = useCallback(
    (arc: GlobeArc) => {
      setSelectedArcId(arc.id);
      setShowTelemetryCard(true);
      setActivePreset(null);
      const midLat = (arc.originLat + arc.targetLat) * 0.5;
      // Handle trans-Pacific shortest longitude midpoint cleanly
      let dLon = arc.targetLon - arc.originLon;
      if (dLon > 180) dLon -= 360;
      if (dLon < -180) dLon += 360;
      let midLon = arc.originLon + dLon * 0.5;
      if (midLon > 180) midLon -= 360;
      if (midLon < -180) midLon += 360;
      const distKm = haversineKm(arc.originLat, arc.originLon, arc.targetLat, arc.targetLon);
      const camDist = distKm > 7500 ? 5.65 : distKm > 3200 ? 5.1 : 4.65;
      flyToCoordinate(midLat, midLon, camDist);
    },
    [flyToCoordinate]
  );

  const handleOpenInspector = useCallback(
    (arc: GlobeArc) => {
      const found = logs.find((l) => l.id === arc.flowId);
      if (found) {
        onSelectFlow(found);
      }
    },
    [logs, onSelectFlow]
  );

  const handleExportSnapshot = useCallback(() => {
    let dataUrl: string | null = null;
    if (viewMode === "2d") {
      dataUrl = map2dRef.current?.exportPng() ?? null;
    } else if (rendererRef.current) {
      renderOnceRef.current?.();
      dataUrl = rendererRef.current.domElement.toDataURL("image/png");
    }
    if (!dataUrl) return;
    const link = document.createElement("a");
    link.href = dataUrl;
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    link.download = `flowlens-routes-${viewMode}-${ts}.png`;
    link.click();
    setExportMsg("已导出航线快照 PNG");
    window.setTimeout(() => setExportMsg(null), 2200);
  }, [viewMode]);

  // Spacebar toggles auto-rotation inside Global Routes (ignoring inputs)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = document.activeElement as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el?.isContentEditable) {
        return;
      }
      e.preventDefault();
      setPaused((p) => !p);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Sync static 3D layer visibility without rebuilding WebGLRenderer
  useEffect(() => {
    const objs = layerObjectsRef.current;
    if (objs.coastlines) objs.coastlines.visible = layers.coastlines;
    if (objs.landDots) objs.landDots.visible = layers.landDots;
    if (objs.graticule) objs.graticule.visible = layers.graticule;
    if (objs.atmosphere) objs.atmosphere.visible = layers.atmosphere;
    for (const p of pulsesRef.current) {
      p.mesh.visible = layers.pulses;
    }
    if (labelOverlayRef.current) {
      labelOverlayRef.current.style.display = layers.labels ? "block" : "none";
    }
    renderOnceRef.current?.();
  }, [layers]);

  // 1. Mount Three.js 3D Optical Globe ONCE per 3D entry / theme / motionMode
  useEffect(() => {
    if (viewMode !== "3d") return;
    const container = mountRef.current;
    if (!container) return;

    const reducedMotion =
      motionMode === "minimal" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const isDark = theme === "dark";

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      38,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.1,
      100
    );
    camera.position.set(0, 0.12, DEFAULT_PRESET.distance);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: true,
      powerPreference: "default",
    });
    renderer.setClearColor(isDark ? 0x0b0d11 : 0xf7f8fa, 1);
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(Math.max(1, container.clientWidth), Math.max(1, container.clientHeight));
    container.innerHTML = "";
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const staticDisposables: { dispose: () => void }[] = [];
    const globeGroup = new THREE.Group();
    const initRot = latLonToGlobeRotation(DEFAULT_PRESET.lat, DEFAULT_PRESET.lon);
    globeGroup.rotation.x = initRot.rotX;
    globeGroup.rotation.y = initRot.rotY;
    scene.add(globeGroup);
    globeGroupRef.current = globeGroup;

    // Optical core sphere with Fresnel curvature shader
    const coreGeo = new THREE.SphereGeometry(GLOBE_RADIUS * 0.994, 56, 56);
    const coreMat = createCoreGlobeMaterial(isDark);
    staticDisposables.push(coreGeo, coreMat);
    globeGroup.add(new THREE.Mesh(coreGeo, coreMat));

    // Atmospheric outer optical halo
    const atmoGeo = new THREE.SphereGeometry(GLOBE_RADIUS * 1.08, 48, 48);
    const atmoMat = createAtmosphereMaterial(isDark);
    staticDisposables.push(atmoGeo, atmoMat);
    const atmoMesh = new THREE.Mesh(atmoGeo, atmoMat);
    atmoMesh.visible = layersRef.current.atmosphere;
    globeGroup.add(atmoMesh);

    // Clean 30-degree meridian/parallel graticule (zero triangulated diagonal edges!)
    const graticuleGeo = buildGraticuleGeometry(GLOBE_RADIUS + 0.002);
    const graticuleMat = new THREE.LineBasicMaterial({
      color: isDark ? 0x475569 : 0x94a3b8,
      transparent: true,
      opacity: isDark ? 0.24 : 0.22,
    });
    staticDisposables.push(graticuleGeo, graticuleMat);
    const graticuleObj = new THREE.LineSegments(graticuleGeo, graticuleMat);
    graticuleObj.visible = layersRef.current.graticule;
    globeGroup.add(graticuleObj);

    // Crisp offline world coastlines vector layer
    const coastGeo = buildCoastlinesGeometry(GLOBE_RADIUS + 0.006);
    const coastMat = new THREE.LineBasicMaterial({
      color: isDark ? 0x7dd3fc : 0x475569,
      transparent: true,
      opacity: isDark ? 0.45 : 0.56,
    });
    staticDisposables.push(coastGeo, coastMat);
    const coastObj = new THREE.LineSegments(coastGeo, coastMat);
    coastObj.visible = layersRef.current.coastlines;
    globeGroup.add(coastObj);

    // Offline land-masked Fibonacci dot-matrix (oceans stay clean!)
    const unitLandPts = getLandFibonacciPoints(6800);
    const scaledLandPts = new Float32Array(unitLandPts.length);
    const landR = GLOBE_RADIUS + 0.009;
    for (let i = 0; i < unitLandPts.length; i++) {
      scaledLandPts[i] = unitLandPts[i] * landR;
    }
    const dotGeo = new THREE.BufferGeometry();
    dotGeo.setAttribute("position", new THREE.BufferAttribute(scaledLandPts, 3));
    const dotMat = new THREE.PointsMaterial({
      color: isDark ? 0x93c5fd : 0x334155,
      size: 0.025,
      transparent: true,
      opacity: isDark ? 0.55 : 0.46,
    });
    staticDisposables.push(dotGeo, dotMat);
    const landDotsObj = new THREE.Points(dotGeo, dotMat);
    landDotsObj.visible = layersRef.current.landDots;
    globeGroup.add(landDotsObj);

    // Origin Hub Beacon ("本机" at Shanghai 31.23, 121.47)
    const originPos = latLonToVec3(31.23, 121.47, GLOBE_RADIUS + 0.02);
    const originCoreGeo = new THREE.SphereGeometry(0.036, 16, 16);
    const originCoreMat = new THREE.MeshBasicMaterial({
      color: isDark ? 0x38bdf8 : 0x0284c7,
    });
    staticDisposables.push(originCoreGeo, originCoreMat);
    const originCore = new THREE.Mesh(originCoreGeo, originCoreMat);
    originCore.position.copy(originPos);
    globeGroup.add(originCore);

    const originRingGeo = new THREE.RingGeometry(0.048, 0.068, 28);
    const originRingMat = new THREE.MeshBasicMaterial({
      color: isDark ? 0x38bdf8 : 0x0284c7,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.65,
    });
    staticDisposables.push(originRingGeo, originRingMat);
    const originRing = new THREE.Mesh(originRingGeo, originRingMat);
    originRing.position.copy(originPos);
    originRing.lookAt(originPos.clone().multiplyScalar(2));
    globeGroup.add(originRing);

    layerObjectsRef.current = {
      coastlines: coastObj,
      landDots: landDotsObj,
      graticule: graticuleObj,
      atmosphere: atmoMesh,
    };

    // Dynamic arcs subgroup updated independently without recreating WebGLRenderer
    const arcsGroup = new THREE.Group();
    globeGroup.add(arcsGroup);
    arcsGroupRef.current = arcsGroup;

    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    const tmpWorld = new THREE.Vector3();
    const tmpProj = new THREE.Vector3();
    const tmpNormal = new THREE.Vector3();
    const camDir = new THREE.Vector3();

    let dragging = false;
    let movedDuringDrag = false;
    let lastX = 0;
    let lastY = 0;
    let velX = 0;
    let velY = 0;
    let rafId = 0;
    let clockSec = 0;
    let lastTs = performance.now();

    const syncProjectedLabels = () => {
      const overlay = labelOverlayRef.current;
      if (!overlay || !layersRef.current.labels) return;
      const targets = labelTargetsRef.current;
      const w = container.clientWidth;
      const h = container.clientHeight;
      globeGroup.updateMatrixWorld();

      // Ensure exact DOM node pool size
      while (overlay.children.length < targets.length) {
        const el = document.createElement("div");
        el.className = "fl-globe-pin";
        overlay.appendChild(el);
      }
      while (overlay.children.length > targets.length) {
        overlay.removeChild(overlay.lastChild!);
      }

      const placed: { x: number; y: number; w: number; h: number }[] = [];

      for (let i = 0; i < targets.length; i++) {
        const t = targets[i];
        const el = overlay.children[i] as HTMLDivElement;
        tmpWorld.copy(t.localPos).applyMatrix4(globeGroup.matrixWorld);
        tmpNormal.copy(tmpWorld).normalize();
        camDir.copy(camera.position).sub(tmpWorld).normalize();
        const facing = tmpNormal.dot(camDir);

        if (facing < 0.14) {
          el.style.opacity = "0";
          continue;
        }

        tmpProj.copy(tmpWorld).project(camera);
        const sx = (tmpProj.x * 0.5 + 0.5) * w;
        const sy = (-tmpProj.y * 0.5 + 0.5) * h;

        if (sx < 16 || sx > w - 16 || sy < 48 || sy > h - 48) {
          el.style.opacity = "0";
          continue;
        }

        const estW = t.text.length * 11 + 18;
        const estH = 22;
        const overlaps = placed.some(
          (b) =>
            sx < b.x + b.w + 4 &&
            sx + estW + 4 > b.x &&
            sy < b.y + b.h + 2 &&
            sy + estH + 2 > b.y
        );
        if (overlaps && !t.isOrigin) {
          el.style.opacity = "0";
          continue;
        }
        placed.push({ x: sx, y: sy, w: estW, h: estH });

        if (el.textContent !== t.text) el.textContent = t.text;
        el.style.color = t.color;
        el.style.opacity = String(Math.min(1, (facing - 0.12) * 3.2));
        el.style.transform = `translate3d(${Math.round(sx + 8)}px, ${Math.round(sy - 11)}px, 0)`;
      }
    };

    const renderOnce = () => {
      renderer.render(scene, camera);
      syncProjectedLabels();
    };
    renderOnceRef.current = renderOnce;

    const stopLoop = () => {
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const renderLoop = (now: number) => {
      if (document.hidden) {
        rafId = 0;
        return;
      }
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;

      const isPaused = pausedRef.current;
      const isHovering = hoveredArcIdRef.current !== null;

      // Smooth damped camera flight toward selected preset or target coordinate
      const fl = flightRef.current;
      if (fl.active && !dragging) {
        const dx = fl.targetRotX - globeGroup.rotation.x;
        const dy = shortestAngleDelta(globeGroup.rotation.y, fl.targetRotY);
        const dz = fl.targetCamZ - camera.position.z;
        globeGroup.rotation.x += dx * 0.12;
        globeGroup.rotation.y += dy * 0.12;
        camera.position.z += dz * 0.14;
        if (Math.abs(dx) < 0.0015 && Math.abs(dy) < 0.0015 && Math.abs(dz) < 0.003) {
          globeGroup.rotation.x = fl.targetRotX;
          globeGroup.rotation.y = fl.targetRotY;
          camera.position.z = fl.targetCamZ;
          fl.active = false;
        }
      } else if (!dragging) {
        if (!reducedMotion && !isPaused && !isHovering) {
          globeGroup.rotation.y += dt * 0.045 + velX;
        } else {
          globeGroup.rotation.y += velX;
        }
        globeGroup.rotation.x = Math.max(-1.05, Math.min(1.05, globeGroup.rotation.x + velY));
        velX *= 0.91;
        velY *= 0.91;
      }

      // Animate origin beacon ring & traveling optical packets
      if (!reducedMotion && !isPaused) {
        clockSec += dt;
        const ringScale = 1 + ((clockSec * 0.7) % 1) * 1.15;
        originRing.scale.set(ringScale, ringScale, 1);
        originRingMat.opacity = Math.max(0, 0.72 * (1 - ((clockSec * 0.7) % 1)));

        if (layersRef.current.pulses) {
          for (const pulse of pulsesRef.current) {
            const t = (clockSec * pulse.speed + pulse.offset) % 1;
            pulse.curve.getPoint(t, pulse.mesh.position);
          }
        }
      }

      renderer.render(scene, camera);
      syncProjectedLabels();

      const stillMoving =
        fl.active ||
        dragging ||
        Math.abs(velX) > 0.0001 ||
        Math.abs(velY) > 0.0001;

      if ((reducedMotion || isPaused) && !stillMoving) {
        rafId = 0;
        return;
      }
      rafId = requestAnimationFrame(renderLoop);
    };

    const startLoop = () => {
      if (document.hidden || rafId !== 0) return;
      lastTs = performance.now();
      rafId = requestAnimationFrame(renderLoop);
    };
    startLoopRef.current = startLoop;

    const raycastArc = (clientX: number, clientY: number): GlobeArc | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObjects(pickTargetsRef.current, false);
      for (const hit of hits) {
        const arc = hit.object.userData?.arc as GlobeArc | undefined;
        if (arc) return arc;
      }
      return null;
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopLoop();
      } else if (!reducedMotion && !pausedRef.current) {
        startLoop();
      } else {
        renderOnce();
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      dragging = true;
      movedDuringDrag = false;
      flightRef.current.active = false;
      lastX = e.clientX;
      lastY = e.clientY;
      renderer.domElement.setPointerCapture(e.pointerId);
      renderer.domElement.style.cursor = "grabbing";
      startLoop();
    };

    const onPointerMove = (e: PointerEvent) => {
      if (dragging) {
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        if (Math.hypot(dx, dy) > 3) {
          movedDuringDrag = true;
          setActivePreset(null);
        }
        lastX = e.clientX;
        lastY = e.clientY;
        velX = dx * 0.0052;
        velY = dy * 0.0042;
        globeGroup.rotation.y += velX;
        globeGroup.rotation.x = Math.max(-1.05, Math.min(1.05, globeGroup.rotation.x + velY));
        if (reducedMotion || pausedRef.current) renderOnce();
        return;
      }

      const hit = raycastArc(e.clientX, e.clientY);
      const rect = renderer.domElement.getBoundingClientRect();
      renderer.domElement.style.cursor = hit ? "pointer" : "grab";
      const nextId = hit?.id ?? null;
      if (nextId !== hoveredArcIdRef.current) {
        setHoveredArcId(nextId);
      }
      if (hit) {
        setHoverInfo({
          arc: hit,
          x: e.clientX - rect.left,
          y: e.clientY - rect.top,
          distanceKm: haversineKm(hit.originLat, hit.originLon, hit.targetLat, hit.targetLon),
        });
      } else {
        setHoverInfo(null);
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (dragging && !movedDuringDrag) {
        const hit = raycastArc(e.clientX, e.clientY);
        if (hit) {
          setSelectedArcId(hit.id);
          setShowTelemetryCard(true);
        }
      }
      dragging = false;
      renderer.domElement.style.cursor = "grab";
      try {
        renderer.domElement.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    };

    const onPointerLeave = () => {
      setHoveredArcId(null);
      setHoverInfo(null);
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const baseZ = flightRef.current.active ? flightRef.current.targetCamZ : camera.position.z;
      const nextZ = Math.max(2.75, Math.min(7.4, baseZ + Math.sign(e.deltaY) * 0.38));
      flightRef.current = {
        active: true,
        targetRotX: globeGroup.rotation.x,
        targetRotY: globeGroup.rotation.y,
        targetCamZ: nextZ,
      };
      startLoop();
    };

    const onDoubleClick = () => {
      const target = latLonToGlobeRotation(DEFAULT_PRESET.lat, DEFAULT_PRESET.lon);
      setActivePreset(DEFAULT_PRESET.id);
      flightRef.current = {
        active: true,
        targetRotX: target.rotX,
        targetRotY: target.rotY,
        targetCamZ: DEFAULT_PRESET.distance,
      };
      startLoop();
    };

    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointermove", onPointerMove);
    renderer.domElement.addEventListener("pointerup", onPointerUp);
    renderer.domElement.addEventListener("pointerleave", onPointerLeave);
    renderer.domElement.addEventListener("wheel", onWheel, { passive: false });
    renderer.domElement.addEventListener("dblclick", onDoubleClick);
    document.addEventListener("visibilitychange", onVisibilityChange);

    const ro = new ResizeObserver(() => {
      if (!container) return;
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      renderOnce();
    });
    ro.observe(container);

    if (!document.hidden) {
      if (reducedMotion || pausedRef.current) {
        renderOnce();
      } else {
        startLoop();
      }
    }

    // STRICT GPU CLEANUP ON LENS EXIT OR SWITCH TO 2D
    return () => {
      stopLoop();
      renderOnceRef.current = null;
      startLoopRef.current = null;
      rendererRef.current = null;
      cameraRef.current = null;
      globeGroupRef.current = null;
      arcsGroupRef.current = null;
      layerObjectsRef.current = {};
      pickTargetsRef.current = [];
      pulsesRef.current = [];
      document.removeEventListener("visibilitychange", onVisibilityChange);
      ro.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      renderer.domElement.removeEventListener("pointerleave", onPointerLeave);
      renderer.domElement.removeEventListener("wheel", onWheel);
      renderer.domElement.removeEventListener("dblclick", onDoubleClick);
      for (const item of arcDisposablesRef.current) {
        item.dispose();
      }
      arcDisposablesRef.current = [];
      for (const item of staticDisposables) {
        item.dispose();
      }
      renderer.dispose();
      renderer.forceContextLoss();
      if (renderer.domElement.parentNode) {
        renderer.domElement.parentNode.removeChild(renderer.domElement);
      }
    };
  }, [theme, motionMode, viewMode]);

  // Wake rAF loop when resuming rotation
  useEffect(() => {
    if (!paused && viewMode === "3d") {
      startLoopRef.current?.();
    }
  }, [paused, viewMode]);

  // 2. Incrementally rebuild volumetric arc tubes, beacons, pulses & label anchors
  // Only dim non-focused routes when user explicitly hovers or selects an arc
  const activeHighlightId = hoveredArcId ?? selectedArcId;
  const arcGeometryKey = useMemo(
    () =>
      filteredArcs
        .map(
          (a) =>
            `${a.id}:${a.targetCountry}:${a.targetLat.toFixed(1)},${a.targetLon.toFixed(1)}:${a.policyAction}:${a.proxyNode ?? ""}:${a.riskLevel}:${Math.round((a.rxBps + a.txBps) / 25000)}`
        )
        .join("|"),
    [filteredArcs]
  );

  useEffect(() => {
    if (viewMode !== "3d") return;
    const group = arcsGroupRef.current;
    if (!group) return;

    while (group.children.length > 0) {
      group.remove(group.children[0]);
    }
    for (const d of arcDisposablesRef.current) {
      d.dispose();
    }
    arcDisposablesRef.current = [];
    pickTargetsRef.current = [];
    pulsesRef.current = [];

    const disposables: { dispose: () => void }[] = [];
    const pickables: THREE.Object3D[] = [];
    const nextPulses: AnimatedPulse[] = [];
    const nextLabels: LabelTarget[] = [
      {
        key: "origin",
        text: "本机",
        localPos: latLonToVec3(31.23, 121.47, GLOBE_RADIUS + 0.04),
        color: theme === "dark" ? "#38bdf8" : "#0369a1",
        isOrigin: true,
      },
    ];
    const seenLabels = new Set<string>();
    const destFanCounter = new Map<string, number>();
    const isDark = theme === "dark";

    const sharedPulseGeo = new THREE.SphereGeometry(0.024, 10, 10);
    const sharedNodeGeo = new THREE.SphereGeometry(0.028, 12, 12);
    const sharedProxyGeo = new THREE.OctahedronGeometry(0.038, 0);
    disposables.push(sharedPulseGeo, sharedNodeGeo, sharedProxyGeo);

    filteredArcs.forEach((arc, idx) => {
      const isAlert = arc.riskLevel === "high" || arc.policyAction === "reject";
      const isDirect = arc.policyAction === "direct";
      const isFocused = activeHighlightId === arc.id;
      const dimOthers = Boolean(activeHighlightId) && !isFocused;
      const throughput = arc.rxBps + arc.txBps;
      const radius = isFocused
        ? 0.0155
        : Math.min(0.0125, Math.max(0.0055, 0.0045 + Math.log10(Math.max(10, throughput)) * 0.0012));

      const destKey = `${arc.targetLat.toFixed(1)},${arc.targetLon.toFixed(1)}`;
      const fan = destFanCounter.get(destKey) ?? 0;
      destFanCounter.set(destKey, fan + 1);

      const hasProxyHop =
        arc.policyAction === "proxy" && arc.proxyLat != null && arc.proxyLon != null;

      const addTubeLeg = (
        curve: THREE.QuadraticBezierCurve3,
        colorHex: number,
        pulseSpeedBoost: number,
        phaseOffset: number
      ) => {
        const tubeGeo = new THREE.TubeGeometry(curve, 36, radius, 6, false);
        const tubeMat = new THREE.MeshBasicMaterial({
          color: colorHex,
          transparent: true,
          opacity: dimOthers ? 0.2 : isFocused ? 0.98 : 0.82,
        });
        disposables.push(tubeGeo, tubeMat);
        const mesh = new THREE.Mesh(tubeGeo, tubeMat);
        mesh.userData = { arc };
        group.add(mesh);
        pickables.push(mesh);

        if (!dimOthers && (throughput > 0 || isFocused || filteredArcs.length <= 12)) {
          const pulseMat = new THREE.MeshBasicMaterial({
            color: isFocused ? 0xffffff : colorHex,
          });
          disposables.push(pulseMat);
          const pulseMesh = new THREE.Mesh(sharedPulseGeo, pulseMat);
          pulseMesh.scale.setScalar(isFocused ? 1.28 : 0.92);
          pulseMesh.visible = layersRef.current.pulses;
          curve.getPoint(phaseOffset % 1, pulseMesh.position);
          group.add(pulseMesh);
          nextPulses.push({
            curve,
            mesh: pulseMesh,
            speed: pulseSpeedBoost,
            offset: phaseOffset,
          });
        }
      };

      const speedBase = throughput > 800_000 ? 0.52 : throughput > 50_000 ? 0.36 : 0.24;

      if (hasProxyHop) {
        const hop1Color = isDark ? 0xf59e0b : 0xd97706;
        const hop2Color = isAlert
          ? isDark
            ? 0xef4444
            : 0xdc2626
          : isDark
            ? 0x38bdf8
            : 0x0284c7;

        const c1 = buildArcCurve(
          arc.originLat,
          arc.originLon,
          arc.proxyLat!,
          arc.proxyLon!,
          0.08,
          fan
        );
        const c2 = buildArcCurve(
          arc.proxyLat!,
          arc.proxyLon!,
          arc.targetLat,
          arc.targetLon,
          0.16,
          fan
        );
        addTubeLeg(c1, hop1Color, speedBase, idx * 0.13);
        addTubeLeg(c2, hop2Color, speedBase * 0.92, idx * 0.13 + 0.45);

        const proxyPos = latLonToVec3(arc.proxyLat!, arc.proxyLon!, GLOBE_RADIUS + 0.025);
        const proxyMat = new THREE.MeshBasicMaterial({
          color: hop1Color,
          transparent: true,
          opacity: dimOthers ? 0.3 : 0.96,
        });
        disposables.push(proxyMat);
        const proxyBeacon = new THREE.Mesh(sharedProxyGeo, proxyMat);
        proxyBeacon.position.copy(proxyPos);
        proxyBeacon.userData = { arc };
        group.add(proxyBeacon);
        pickables.push(proxyBeacon);

        if (arc.proxyNode && !seenLabels.has(`proxy:${arc.proxyNode}`)) {
          seenLabels.add(`proxy:${arc.proxyNode}`);
          nextLabels.push({
            key: `proxy:${arc.proxyNode}`,
            text: arc.proxyNode,
            localPos: latLonToVec3(arc.proxyLat!, arc.proxyLon!, GLOBE_RADIUS + 0.045),
            color: isDark ? "#fbbf24" : "#b45309",
          });
        }
      } else {
        const directColor = isAlert
          ? isDark
            ? 0xef4444
            : 0xdc2626
          : isDirect
            ? isDark
              ? 0x34d399
              : 0x059669
            : isDark
              ? 0x38bdf8
              : 0x1d4ed8;
        const curve = buildArcCurve(
          arc.originLat,
          arc.originLon,
          arc.targetLat,
          arc.targetLon,
          0.15,
          fan
        );
        addTubeLeg(curve, directColor, speedBase, idx * 0.17);
      }

      // Destination node beacon
      const targetPos = latLonToVec3(arc.targetLat, arc.targetLon, GLOBE_RADIUS + 0.022);
      const destColor = isAlert
        ? isDark
          ? 0xef4444
          : 0xdc2626
        : isDirect
          ? isDark
            ? 0x34d399
            : 0x059669
          : isDark
            ? 0x38bdf8
            : 0x0284c7;
      const beaconMat = new THREE.MeshBasicMaterial({
        color: destColor,
        transparent: true,
        opacity: dimOthers ? 0.3 : 1,
      });
      disposables.push(beaconMat);
      const beacon = new THREE.Mesh(sharedNodeGeo, beaconMat);
      beacon.position.copy(targetPos);
      beacon.scale.setScalar(isFocused ? 1.48 : 1);
      beacon.userData = { arc };
      group.add(beacon);
      pickables.push(beacon);

      if (isFocused) {
        const ringGeo = new THREE.RingGeometry(0.052, 0.072, 24);
        const ringMat = new THREE.MeshBasicMaterial({
          color: destColor,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.72,
        });
        disposables.push(ringGeo, ringMat);
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.position.copy(targetPos);
        ring.lookAt(targetPos.clone().multiplyScalar(2));
        group.add(ring);
      }

      if (!seenLabels.has(arc.targetCountry)) {
        seenLabels.add(arc.targetCountry);
        nextLabels.push({
          key: arc.targetCountry,
          text: arc.targetCountry,
          localPos: latLonToVec3(arc.targetLat, arc.targetLon, GLOBE_RADIUS + 0.045),
          color: isAlert
            ? isDark
              ? "#f87171"
              : "#dc2626"
            : isDirect
              ? isDark
                ? "#34d399"
                : "#047857"
              : isDark
                ? "#38bdf8"
                : "#0369a1",
        });
      }
    });

    arcDisposablesRef.current = disposables;
    pickTargetsRef.current = pickables;
    pulsesRef.current = nextPulses;
    labelTargetsRef.current = nextLabels;
    renderOnceRef.current?.();
  }, [arcGeometryKey, activeHighlightId, theme, viewMode]);

  const selectedDistanceKm = cardArc
    ? haversineKm(
        cardArc.originLat,
        cardArc.originLon,
        cardArc.targetLat,
        cardArc.targetLon
      )
    : 0;

  return (
    <section aria-label="全球流向航线指挥舞台" className="fl-globe-split fl-view-enter">
      {/* Main 3D / 2D Interactive Optical Stage */}
      <div
        className="surface-panel"
        style={{
          position: "relative",
          borderRadius: "var(--radius-outer)",
          overflow: "hidden",
          minHeight: 0,
          background: "var(--bg-canvas)",
        }}
      >
        {/* Top-Left Compact Telemetry & Clickable Legend */}
        <div
          className="fl-globe-hud-top"
          style={{
            position: "absolute",
            top: 12,
            left: 14,
            zIndex: 6,
            pointerEvents: "none",
            display: "flex",
            flexDirection: "column",
            gap: 6,
            maxWidth: "calc(100% - 290px)",
          }}
        >
          <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
            <h1 style={{ margin: 0, fontSize: 15, fontWeight: 650, letterSpacing: "-0.015em" }}>
              全球流向航线
            </h1>
            <div
              className="tabular fl-globe-kpi-extra"
              style={{
                display: "flex",
                alignItems: "center",
                gap: 12,
                fontSize: 12,
                color: "var(--text-secondary)",
              }}
            >
              <span>{stageMetrics.routeCount} 条航线</span>
              <span>{stageMetrics.regionCount} 个地区</span>
              <span style={{ color: "var(--flow-rx-shift)", fontWeight: 600 }}>
                ↓ {formatRate(stageMetrics.rxBps, rateUnit)}
              </span>
              <span style={{ color: "var(--flow-tx-base)", fontWeight: 600 }}>
                ↑ {formatRate(stageMetrics.txBps, rateUnit)}
              </span>
              <span>代理占比 {stageMetrics.proxyPct}%</span>
            </div>
          </div>

          {/* Clickable Semantic Legend */}
          <div
            className="fl-globe-legend-row"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              flexWrap: "wrap",
              pointerEvents: "auto",
            }}
          >
            <button
              type="button"
              className="fl-globe-legend-btn"
              data-active={policyFilter === "proxy"}
              onClick={() => setPolicyFilter((p) => (p === "proxy" ? "all" : "proxy"))}
              title="点击仅查看代理中转航线"
            >
              <span className="fl-legend-dot" style={{ background: "#d97706" }} />
              代理中转 ({stageMetrics.proxyCount})
            </button>
            <button
              type="button"
              className="fl-globe-legend-btn"
              data-active={policyFilter === "direct"}
              onClick={() => setPolicyFilter((p) => (p === "direct" ? "all" : "direct"))}
              title="点击仅查看直连出海航线"
            >
              <span className="fl-legend-dot" style={{ background: "var(--flow-direct)" }} />
              直连出海 ({stageMetrics.directCount})
            </button>
            <button
              type="button"
              className="fl-globe-legend-btn"
              data-active={policyFilter === "risk"}
              onClick={() => setPolicyFilter((p) => (p === "risk" ? "all" : "risk"))}
              title="点击仅查看风险与拦截航线"
            >
              <span className="fl-legend-dot" style={{ background: "var(--flow-reject)" }} />
              风险与拦截 ({stageMetrics.riskCount})
            </button>
          </div>
        </div>

        {/* Top-Right View Mode Switch (3D Globe / 2D Flat Map) + Camera Flight Presets */}
        <div
          style={{
            position: "absolute",
            top: 12,
            right: 14,
            zIndex: 7,
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            gap: 6,
          }}
        >
          <div className="fl-segmented" role="tablist" aria-label="地图视图模式">
            <button
              type="button"
              className="fl-seg-item"
              data-active={viewMode === "3d"}
              onClick={() => setViewMode("3d")}
              style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
            >
              <Globe2 size={13} />
              3D 球体
            </button>
            <button
              type="button"
              className="fl-seg-item"
              data-active={viewMode === "2d"}
              onClick={() => setViewMode("2d")}
              style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
            >
              <MapIcon size={13} />
              2D 平面图
            </button>
          </div>

          <div
            className="fl-segmented fl-globe-presets"
            role="group"
            aria-label="区域视角飞掠预设"
          >
            {CAMERA_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="fl-seg-item"
                data-active={activePreset === preset.id}
                onClick={() => handleSelectPreset(preset)}
                style={{ height: 24, padding: "0 8px", fontSize: 12 }}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        {/* Interactive Canvas Stage (3D WebGL or 2D High-DPI Canvas) */}
        {viewMode === "3d" ? (
          <>
            <div ref={mountRef} style={{ width: "100%", height: "100%", cursor: "grab" }} />
            <div
              ref={labelOverlayRef}
              aria-hidden="true"
              style={{
                position: "absolute",
                inset: 0,
                pointerEvents: "none",
                overflow: "hidden",
                zIndex: 4,
              }}
            />
          </>
        ) : (
          <GlobalMap2D
            ref={map2dRef}
            arcs={filteredArcs}
            selectedArcId={selectedArcId}
            theme={theme}
            rateUnit={rateUnit}
            motionMode={motionMode}
            paused={paused}
            layers={layers}
            onSelectArc={(arc) => {
              setSelectedArcId(arc.id);
              setShowTelemetryCard(true);
            }}
            onHoverChange={setHoverInfo}
          />
        )}

        {/* Empty State Notice when Filters Match Zero Routes */}
        {filteredArcs.length === 0 && (
          <div
            className="surface-panel"
            style={{
              position: "absolute",
              top: "50%",
              left: "50%",
              transform: "translate(-50%, -50%)",
              zIndex: 6,
              padding: "12px 16px",
              borderRadius: "var(--radius-inner)",
              textAlign: "center",
              maxWidth: 290,
            }}
          >
            <div style={{ fontWeight: 600, fontSize: 13 }}>当前筛选条件下暂无跨区航线</div>
            <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 4 }}>
              可清空筛选条件，或在顶部切换至「全场景演示」查看多跳跨国航线
            </div>
            {(policyFilter !== "all" || activeOnly || selectedCountry || searchQuery) && (
              <button
                type="button"
                className="fl-btn fl-btn-primary"
                style={{ marginTop: 10, height: 28, fontSize: 12 }}
                onClick={handleResetView}
              >
                恢复全部航线
              </button>
            )}
          </div>
        )}

        {/* Hover Telemetry Tooltip */}
        {hoverInfo && (
          <div
            className="surface-panel"
            style={{
              position: "absolute",
              left: Math.min(Math.max(12, hoverInfo.x + 14), 560),
              top: Math.max(54, hoverInfo.y - 64),
              zIndex: 9,
              pointerEvents: "none",
              padding: "8px 10px",
              borderRadius: "var(--radius-inner)",
              fontSize: 12,
              minWidth: 195,
              maxWidth: 300,
              boxShadow: "0 8px 24px rgba(15, 23, 42, 0.16)",
            }}
          >
            <div className="mono" style={{ fontWeight: 600, color: "var(--text-primary)" }}>
              {hoverInfo.arc.targetHost}
            </div>
            <div style={{ color: "var(--text-secondary)", marginTop: 2 }}>
              {hoverInfo.arc.appName} →{" "}
              {hoverInfo.arc.proxyNode ? `${hoverInfo.arc.proxyNode} → ` : ""}
              {hoverInfo.arc.targetCountry}
            </div>
            <div
              className="tabular"
              style={{
                display: "flex",
                justifyContent: "space-between",
                gap: 10,
                marginTop: 4,
                fontWeight: 600,
              }}
            >
              <span style={{ color: "var(--flow-rx-shift)" }}>
                ↓ {formatRate(hoverInfo.arc.rxBps, rateUnit)} ↑{" "}
                {formatRate(hoverInfo.arc.txBps, rateUnit)}
              </span>
              <span style={{ color: "var(--text-muted)", fontWeight: 500 }}>
                {hoverInfo.distanceKm.toLocaleString()} km
              </span>
            </div>
          </div>
        )}

        {/* Bottom-Right Optical Instrument Stage Controls */}
        <div
          style={{
            position: "absolute",
            bottom: 14,
            right: 14,
            zIndex: 8,
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            gap: 8,
          }}
        >
          {layerMenuOpen && (
            <div
              className="surface-panel"
              role="menu"
              aria-label="图层可见性设置"
              style={{
                padding: "10px 12px",
                borderRadius: "var(--radius-inner)",
                display: "flex",
                flexDirection: "column",
                gap: 7,
                minWidth: 168,
                boxShadow: "0 10px 28px rgba(15, 23, 42, 0.16)",
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>
                地理与光学图层
              </div>
              {LAYER_LABELS.map((item) => (
                <label
                  key={item.key}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    fontSize: 12.5,
                    cursor: "pointer",
                    color: "var(--text-primary)",
                  }}
                >
                  <span>{item.label}</span>
                  <input
                    type="checkbox"
                    checked={layers[item.key]}
                    onChange={(e) =>
                      setLayers((prev) => ({ ...prev, [item.key]: e.target.checked }))
                    }
                    style={{ accentColor: "var(--flow-rx-base)", cursor: "pointer" }}
                  />
                </label>
              ))}
            </div>
          )}

          {exportMsg && (
            <div
              className="surface-panel"
              style={{
                padding: "5px 10px",
                borderRadius: "var(--radius-control)",
                fontSize: 12,
                color: "var(--flow-direct)",
                fontWeight: 500,
              }}
            >
              {exportMsg}
            </div>
          )}

          <div
            className="surface-panel"
            role="toolbar"
            aria-label="地球与航线操控工具栏"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: 4,
              borderRadius: "var(--radius-inner)",
            }}
          >
            <button
              type="button"
              className="fl-btn"
              style={{ width: 28, height: 28, padding: 0 }}
              onClick={() => handleZoom(-0.55)}
              title="放大视图"
              aria-label="放大视图"
            >
              <ZoomIn size={14} />
            </button>
            <button
              type="button"
              className="fl-btn"
              style={{ width: 28, height: 28, padding: 0 }}
              onClick={() => handleZoom(0.55)}
              title="缩小视图"
              aria-label="缩小视图"
            >
              <ZoomOut size={14} />
            </button>
            <button
              type="button"
              className="fl-btn"
              style={{
                width: 28,
                height: 28,
                padding: 0,
                borderColor: paused ? "var(--flow-tx-base)" : undefined,
                color: paused ? "var(--flow-tx-base)" : undefined,
              }}
              onClick={() => setPaused((p) => !p)}
              title={paused ? "继续自转与光粒流动 (Space)" : "暂停自转与光粒 (Space)"}
              aria-label={paused ? "继续自转" : "暂停自转"}
            >
              {paused ? <Play size={14} /> : <Pause size={14} />}
            </button>
            <button
              type="button"
              className="fl-btn"
              style={{ width: 28, height: 28, padding: 0 }}
              onClick={() => handleSelectPreset(DEFAULT_PRESET)}
              title="重置视角至亚太枢纽 (双击画布亦可复位)"
              aria-label="重置视角"
            >
              <RotateCcw size={14} />
            </button>
            <button
              type="button"
              className="fl-btn"
              style={{
                width: 28,
                height: 28,
                padding: 0,
                borderColor: layerMenuOpen ? "var(--flow-rx-base)" : undefined,
                color: layerMenuOpen ? "var(--flow-rx-base)" : undefined,
                background: layerMenuOpen ? "var(--accent-rx-soft)" : undefined,
              }}
              onClick={() => setLayerMenuOpen((o) => !o)}
              title="切换地理与光学图层"
              aria-label="图层设置"
              aria-expanded={layerMenuOpen}
            >
              <Layers size={14} />
            </button>
            <button
              type="button"
              className="fl-btn"
              style={{ width: 28, height: 28, padding: 0 }}
              onClick={handleExportSnapshot}
              title="导出当前航线图为 PNG 快照"
              aria-label="导出航线快照"
            >
              <Camera size={14} />
            </button>
          </div>
        </div>

        {/* Bottom-Left Upgraded Route Telemetry & Action Card */}
        {cardArc && showTelemetryCard && (
          <div
            className="surface-panel fl-globe-telemetry-card"
            style={{
              position: "absolute",
              bottom: 14,
              left: 14,
              zIndex: 7,
              padding: "10px 12px",
              borderRadius: "var(--radius-inner)",
              width: "min(350px, calc(100% - 240px))",
              fontSize: 12.5,
            }}
          >
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
              <div style={{ minWidth: 0 }}>
                <div
                  className="mono"
                  style={{
                    fontWeight: 650,
                    color: "var(--text-primary)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                  title={cardArc.targetHost}
                >
                  {cardArc.targetHost}
                </div>
                <div style={{ marginTop: 2, fontSize: 12, color: "var(--text-secondary)" }}>
                  {cardArc.appName} / {cardArc.serviceName}
                </div>
              </div>
              <button
                type="button"
                className="fl-btn"
                style={{ width: 22, height: 22, padding: 0, border: "none", background: "transparent" }}
                onClick={() => {
                  setSelectedArcId(null);
                  setShowTelemetryCard(false);
                }}
                title="收起航线卡片"
                aria-label="收起航线卡片"
              >
                <X size={13} />
              </button>
            </div>

            <div
              style={{
                marginTop: 7,
                padding: "5px 8px",
                borderRadius: 6,
                background: "var(--bg-elevated)",
                fontSize: 12,
                color: "var(--text-primary)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                本机 →{" "}
                {cardArc.proxyNode ? `${cardArc.proxyNode} → ` : "直连 → "}
                {cardArc.targetCountry}
              </span>
              <span className="tabular" style={{ color: "var(--text-muted)", flexShrink: 0 }}>
                约 {selectedDistanceKm.toLocaleString()} km
              </span>
            </div>

            <div
              className="tabular"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                marginTop: 8,
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <span style={{ color: "var(--flow-rx-shift)", fontWeight: 600 }}>
                ↓ {formatRate(cardArc.rxBps, rateUnit)} ↑{" "}
                {formatRate(cardArc.txBps, rateUnit)}
              </span>

              <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                <button
                  type="button"
                  className="fl-btn"
                  style={{ height: 24, padding: "0 7px", fontSize: 11.5 }}
                  onClick={() => handleFocusArc(cardArc)}
                  title="将视角平滑聚焦到该航线"
                >
                  <Crosshair size={12} />
                  聚焦
                </button>
                <button
                  type="button"
                  className="fl-btn"
                  style={{ height: 24, padding: "0 7px", fontSize: 11.5 }}
                  onClick={() => handleOpenInspector(cardArc)}
                  title="打开右侧流向审计抽屉（支持 AI 研判与阻断）"
                >
                  <ExternalLink size={12} />
                  详情
                </button>
                {onJumpToLogs && (
                  <button
                    type="button"
                    className="fl-btn"
                    style={{ height: 24, padding: "0 7px", fontSize: 11.5 }}
                    onClick={() => onJumpToLogs(cardArc.targetHost)}
                    title="跳转至日志中心并筛选该主机"
                  >
                    <ScrollText size={12} />
                    日志
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Right Interactive Command Panel */}
      <aside
        className="surface-panel"
        aria-label="航线筛选与地区指挥面板"
        style={{
          borderRadius: "var(--radius-outer)",
          padding: 13,
          display: "flex",
          flexDirection: "column",
          gap: 12,
          overflow: "hidden",
          minHeight: 0,
        }}
      >
        {/* Search & Policy Filter Controls */}
        <div style={{ display: "flex", flexDirection: "column", gap: 8, flexShrink: 0 }}>
          <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
            <Search
              size={14}
              style={{
                position: "absolute",
                left: 9,
                color: "var(--text-muted)",
                pointerEvents: "none",
              }}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索主机、应用、节点或地区"
              aria-label="搜索跨区航线"
              style={{
                width: "100%",
                height: 30,
                padding: "0 26px 0 29px",
                borderRadius: "var(--radius-control)",
                border: "1px solid var(--border-subtle)",
                background: "var(--bg-input)",
                color: "var(--text-primary)",
                fontSize: 12.5,
                outline: "none",
              }}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="清空搜索"
                style={{
                  position: "absolute",
                  right: 6,
                  border: "none",
                  background: "transparent",
                  color: "var(--text-muted)",
                  cursor: "pointer",
                  padding: 2,
                  display: "flex",
                }}
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div
            className="fl-segmented"
            role="tablist"
            aria-label="航线策略过滤"
            style={{ width: "100%", display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))" }}
          >
            {(
              [
                { id: "all", label: "全部" },
                { id: "proxy", label: "代理" },
                { id: "direct", label: "直连" },
                { id: "risk", label: "风险" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                className="fl-seg-item"
                data-active={policyFilter === tab.id}
                onClick={() => setPolicyFilter(tab.id)}
                style={{ height: 24, padding: "0 4px", fontSize: 12 }}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              fontSize: 12,
              color: "var(--text-secondary)",
            }}
          >
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={activeOnly}
                onChange={(e) => setActiveOnly(e.target.checked)}
                style={{ accentColor: "var(--flow-rx-base)", cursor: "pointer" }}
              />
              <span>仅看有速率</span>
            </label>

            <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <span>排序</span>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortBy)}
                aria-label="航线排序方式"
                style={{
                  height: 24,
                  padding: "0 6px",
                  borderRadius: 6,
                  border: "1px solid var(--border-subtle)",
                  background: "var(--bg-input)",
                  color: "var(--text-primary)",
                  fontSize: 12,
                  cursor: "pointer",
                }}
              >
                <option value="rate">实时速率</option>
                <option value="region">目的地区</option>
                <option value="app">应用名称</option>
              </select>
            </div>
          </div>
        </div>

        {/* Interactive Destination Region Ranking (Click to Filter + Fly Camera) */}
        <div
          style={{
            borderTop: "1px solid var(--border-subtle)",
            paddingTop: 10,
            flexShrink: 0,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: 8,
            }}
          >
            <h2 style={{ margin: 0, fontSize: 13.5, fontWeight: 600 }}>活跃目的地区</h2>
            {selectedCountry && (
              <button
                type="button"
                onClick={() => setSelectedCountry(null)}
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--flow-rx-base)",
                  fontSize: 12,
                  cursor: "pointer",
                  padding: 0,
                }}
              >
                显示全部
              </button>
            )}
          </div>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 6,
              maxHeight: 152,
              overflowY: "auto",
              paddingRight: 2,
            }}
          >
            {regionStats.list.map((r) => {
              const total = r.rxBps + r.txBps;
              const pct = Math.max(4, (total / regionStats.max) * 100);
              const isSelectedRegion = selectedCountry === r.country;
              return (
                <button
                  key={r.country}
                  type="button"
                  className="fl-row-hover"
                  data-active={isSelectedRegion}
                  onClick={() => {
                    if (isSelectedRegion) {
                      setSelectedCountry(null);
                    } else {
                      setSelectedCountry(r.country);
                      setActivePreset(null);
                      flyToCoordinate(r.lat, r.lon, 4.75);
                    }
                  }}
                  style={{
                    width: "100%",
                    textAlign: "left",
                    padding: "6px 8px",
                    borderRadius: "var(--radius-control)",
                    border: isSelectedRegion
                      ? "1px solid var(--flow-rx-base)"
                      : "1px solid transparent",
                    background: isSelectedRegion ? "var(--accent-rx-soft)" : "transparent",
                    cursor: "pointer",
                    color: "var(--text-primary)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 4,
                  }}
                  title="点击筛选该地区航线并飞掠定位"
                >
                  <div
                    className="tabular"
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      fontSize: 12.5,
                    }}
                  >
                    <span style={{ fontWeight: isSelectedRegion ? 600 : 500, display: "inline-flex", alignItems: "center", gap: 5 }}>
                      <Compass size={12} style={{ color: isSelectedRegion ? "var(--flow-rx-base)" : "var(--text-muted)" }} />
                      {r.country}
                      <span style={{ fontSize: 11.5, color: "var(--text-muted)", fontWeight: 400 }}>
                        {r.count}
                      </span>
                    </span>
                    <span style={{ color: "var(--text-secondary)", fontSize: 12 }}>
                      {formatRate(total, rateUnit)}
                    </span>
                  </div>
                  <div
                    style={{
                      height: 3.5,
                      borderRadius: 2,
                      background: "var(--bg-input)",
                      overflow: "hidden",
                    }}
                  >
                    <div
                      className="fl-bar-smooth"
                      style={{
                        width: `${pct}%`,
                        height: "100%",
                        background: isSelectedRegion ? "var(--flow-rx-base)" : "var(--flow-rx-shift)",
                      }}
                    />
                  </div>
                </button>
              );
            })}
            {regionStats.list.length === 0 && (
              <div style={{ fontSize: 12, color: "var(--text-muted)", padding: "6px 2px" }}>
                暂无跨区目的地记录
              </div>
            )}
          </div>
        </div>

        {/* Full Scrollable Active Cross-Region Routes List */}
        <div
          style={{
            borderTop: "1px solid var(--border-subtle)",
            paddingTop: 10,
            flex: 1,
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
          }}
        >
          <div
            className="tabular"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: 8,
              flexShrink: 0,
            }}
          >
            <h2 style={{ margin: 0, fontSize: 13.5, fontWeight: 600 }}>活跃跨区连接</h2>
            <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
              {filteredArcs.length} / {arcs.length}
            </span>
          </div>

          <div
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: 6,
              paddingRight: 2,
            }}
          >
            {filteredArcs.map((arc) => {
              const pol = policyLabel(arc.policyAction, arc.proxyNode);
              const isSelected = selectedArc?.id === arc.id;
              return (
                <div
                  key={arc.id}
                  className="fl-row-hover"
                  data-active={isSelected}
                  onClick={() => handleFocusArc(arc)}
                  onMouseEnter={() => setHoveredArcId(arc.id)}
                  onMouseLeave={() => setHoveredArcId((prev) => (prev === arc.id ? null : prev))}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      handleFocusArc(arc);
                    }
                  }}
                  style={{
                    textAlign: "left",
                    padding: "8px 9px",
                    borderRadius: "var(--radius-inner)",
                    border: isSelected
                      ? "1px solid var(--flow-rx-base)"
                      : "1px solid var(--border-subtle)",
                    background: isSelected ? "var(--accent-rx-soft)" : "var(--bg-elevated)",
                    cursor: "pointer",
                    color: "var(--text-primary)",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 6,
                    }}
                  >
                    <span
                      className="mono"
                      style={{
                        fontSize: 12.5,
                        fontWeight: 600,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                      title={arc.targetHost}
                    >
                      {arc.targetHost}
                    </span>
                    <button
                      type="button"
                      className="fl-btn"
                      style={{
                        width: 22,
                        height: 22,
                        padding: 0,
                        border: "none",
                        background: "transparent",
                        color: "var(--text-muted)",
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedArcId(arc.id);
                        handleOpenInspector(arc);
                      }}
                      title="查看连接审计详情"
                      aria-label={`查看 ${arc.targetHost} 连接详情`}
                    >
                      <ExternalLink size={12} />
                    </button>
                  </div>

                  <div
                    style={{
                      fontSize: 11.5,
                      color: "var(--text-secondary)",
                      marginTop: 1,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {arc.appName} / {arc.serviceName}
                  </div>

                  <div
                    className="tabular"
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      marginTop: 3,
                      fontSize: 11.5,
                      color: "var(--text-secondary)",
                    }}
                  >
                    <span style={{ color: pol.colorVar }}>
                      {pol.title} {arc.targetCountry}
                    </span>
                    <span style={{ fontWeight: arc.rxBps + arc.txBps > 0 ? 600 : 400 }}>
                      {formatRate(arc.rxBps + arc.txBps, rateUnit)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </aside>
    </section>
  );
}
