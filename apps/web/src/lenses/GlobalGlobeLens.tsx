import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { GlobeArc, TrafficLogEntry } from "../types/flowlens";
import { formatRate, policyLabel } from "../utils/format";

interface GlobalGlobeLensProps {
  arcs: GlobeArc[];
  logs: TrafficLogEntry[];
  theme: "dark" | "light";
  onSelectFlow: (entry: TrafficLogEntry) => void;
}

const GLOBE_RADIUS = 1.68;

function latLonToVec3(lat: number, lon: number, radius: number): THREE.Vector3 {
  const phi = (90 - lat) * (Math.PI / 180);
  const theta = (lon + 180) * (Math.PI / 180);
  const x = -radius * Math.sin(phi) * Math.cos(theta);
  const z = radius * Math.sin(phi) * Math.sin(theta);
  const y = radius * Math.cos(phi);
  return new THREE.Vector3(x, y, z);
}

function buildArcPoints(
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
  altitudeBoost: number
): THREE.Vector3[] {
  const start = latLonToVec3(fromLat, fromLon, GLOBE_RADIUS);
  const end = latLonToVec3(toLat, toLon, GLOBE_RADIUS);
  const distance = start.distanceTo(end);
  const mid = start
    .clone()
    .add(end)
    .multiplyScalar(0.5)
    .normalize()
    .multiplyScalar(GLOBE_RADIUS + Math.min(0.85, distance * 0.28 + altitudeBoost));
  const curve = new THREE.QuadraticBezierCurve3(start, mid, end);
  return curve.getPoints(44);
}

/**
 * Lazy-loaded Three.js 3D Global Flow Arcs lens.
 * Initializes WebGLRenderer ONCE per mount/theme and incrementally updates only `arcsGroup`
 * when new WebSocket frames arrive; strictly disposes every WebGL resource on unmount.
 */
export default function GlobalGlobeLens({
  arcs,
  logs,
  theme,
  onSelectFlow,
}: GlobalGlobeLensProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const arcsGroupRef = useRef<THREE.Group | null>(null);
  const arcDisposablesRef = useRef<{ dispose: () => void }[]>([]);
  const [selectedArc, setSelectedArc] = useState<GlobeArc | null>(null);

  const regionStats = useMemo(() => {
    const map = new Map<string, { country: string; rxBps: number; txBps: number; count: number }>();
    for (const a of arcs) {
      const cur = map.get(a.targetCountry) ?? {
        country: a.targetCountry,
        rxBps: 0,
        txBps: 0,
        count: 0,
      };
      cur.rxBps += a.rxBps;
      cur.txBps += a.txBps;
      cur.count += 1;
      map.set(a.targetCountry, cur);
    }
    const list = Array.from(map.values()).sort(
      (a, b) => b.rxBps + b.txBps - (a.rxBps + a.txBps)
    );
    const max = Math.max(1, ...list.map((i) => i.rxBps + i.txBps));
    return { list, max };
  }, [arcs]);

  useEffect(() => {
    if (!selectedArc && arcs.length > 0) {
      setSelectedArc(arcs[0]);
    }
  }, [arcs, selectedArc]);

  // 1. Mount WebGL scene & globe ONCE per lens entry or theme switch
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const isDark = theme === "dark";

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      40,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.1,
      100
    );
    camera.position.set(0, 0.45, 5.15);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: true,
      powerPreference: "default",
    });
    renderer.setClearColor(isDark ? 0x0b0d11 : 0xf5f7fa, 1);
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(Math.max(1, container.clientWidth), Math.max(1, container.clientHeight));
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const staticDisposables: { dispose: () => void }[] = [];
    const globeGroup = new THREE.Group();
    globeGroup.rotation.y = -2.25;
    globeGroup.rotation.x = 0.28;
    scene.add(globeGroup);

    // Core matte sphere
    const coreGeo = new THREE.SphereGeometry(GLOBE_RADIUS * 0.992, 48, 48);
    const coreMat = new THREE.MeshBasicMaterial({
      color: isDark ? 0x131822 : 0xe4eaf3,
    });
    staticDisposables.push(coreGeo, coreMat);
    globeGroup.add(new THREE.Mesh(coreGeo, coreMat));

    // Meridian/parallel wireframe
    const wireGeo = new THREE.SphereGeometry(GLOBE_RADIUS, 24, 16);
    const wireMat = new THREE.MeshBasicMaterial({
      color: isDark ? 0x475569 : 0x94a3b8,
      wireframe: true,
      transparent: true,
      opacity: isDark ? 0.22 : 0.3,
    });
    staticDisposables.push(wireGeo, wireMat);
    globeGroup.add(new THREE.Mesh(wireGeo, wireMat));

    // Precision Fibonacci dot-matrix shell
    const dotCount = 2200;
    const dotPositions = new Float32Array(dotCount * 3);
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < dotCount; i++) {
      const y = 1 - (i / (dotCount - 1)) * 2;
      const r = Math.sqrt(1 - y * y);
      const theta = goldenAngle * i;
      dotPositions[i * 3] = Math.cos(theta) * r * (GLOBE_RADIUS + 0.008);
      dotPositions[i * 3 + 1] = y * (GLOBE_RADIUS + 0.008);
      dotPositions[i * 3 + 2] = Math.sin(theta) * r * (GLOBE_RADIUS + 0.008);
    }
    const dotGeo = new THREE.BufferGeometry();
    dotGeo.setAttribute("position", new THREE.BufferAttribute(dotPositions, 3));
    const dotMat = new THREE.PointsMaterial({
      color: isDark ? 0x7dd3fc : 0x475569,
      size: 0.022,
      transparent: true,
      opacity: isDark ? 0.42 : 0.38,
    });
    staticDisposables.push(dotGeo, dotMat);
    globeGroup.add(new THREE.Points(dotGeo, dotMat));

    // Dynamic arcs subgroup updated independently without recreating WebGLRenderer
    const arcsGroup = new THREE.Group();
    globeGroup.add(arcsGroup);
    arcsGroupRef.current = arcsGroup;

    // Interactive drag rotation with smooth inertia
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let velX = 0;
    let velY = 0;

    const onPointerDown = (e: PointerEvent) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      renderer.domElement.setPointerCapture(e.pointerId);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      velX = dx * 0.0055;
      velY = dy * 0.004;
      globeGroup.rotation.y += velX;
      globeGroup.rotation.x = Math.max(-0.9, Math.min(0.9, globeGroup.rotation.x + velY));
    };
    const onPointerUp = (e: PointerEvent) => {
      dragging = false;
      try {
        renderer.domElement.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    };

    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointermove", onPointerMove);
    renderer.domElement.addEventListener("pointerup", onPointerUp);

    const ro = new ResizeObserver(() => {
      if (!container) return;
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(container);

    let rafId = 0;
    const renderLoop = () => {
      if (!dragging) {
        if (!reducedMotion) {
          globeGroup.rotation.y += 0.0014 + velX;
        }
        velX *= 0.92;
        velY *= 0.92;
      }
      renderer.render(scene, camera);
      rafId = requestAnimationFrame(renderLoop);
    };
    rafId = requestAnimationFrame(renderLoop);

    // STRICT GPU CLEANUP ON LENS EXIT
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      arcsGroupRef.current = null;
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
  }, [theme]);

  // 2. Incrementally update only arc geometries when flow targets change (no renderer rebuild!)
  const arcGeometryKey = useMemo(
    () =>
      arcs
        .map(
          (a) =>
            `${a.targetCountry}:${a.targetLat.toFixed(1)},${a.targetLon.toFixed(1)}:${a.policyAction}:${a.proxyNode ?? ""}:${a.riskLevel}`
        )
        .join("|"),
    [arcs]
  );

  useEffect(() => {
    const group = arcsGroupRef.current;
    if (!group) return;

    while (group.children.length > 0) {
      group.remove(group.children[0]);
    }
    for (const d of arcDisposablesRef.current) {
      d.dispose();
    }
    arcDisposablesRef.current = [];

    const disposables: { dispose: () => void }[] = [];
    const markers: THREE.Vector3[] = [];
    const isDark = theme === "dark";

    for (const arc of arcs) {
      const isAlert = arc.riskLevel === "high" || arc.policyAction === "reject";
      const hasProxyHop =
        arc.policyAction === "proxy" &&
        arc.proxyLat != null &&
        arc.proxyLon != null;

      if (hasProxyHop) {
        const hop1Pts = buildArcPoints(
          arc.originLat,
          arc.originLon,
          arc.proxyLat!,
          arc.proxyLon!,
          0.09
        );
        const geo1 = new THREE.BufferGeometry().setFromPoints(hop1Pts);
        const mat1 = new THREE.LineBasicMaterial({
          color: 0xf59e0b,
          transparent: true,
          opacity: 0.92,
        });
        disposables.push(geo1, mat1);
        group.add(new THREE.Line(geo1, mat1));

        const hop2Pts = buildArcPoints(
          arc.proxyLat!,
          arc.proxyLon!,
          arc.targetLat,
          arc.targetLon,
          0.18
        );
        const geo2 = new THREE.BufferGeometry().setFromPoints(hop2Pts);
        const mat2 = new THREE.LineBasicMaterial({
          color: isAlert ? 0xef4444 : isDark ? 0x22d3ee : 0x0284c7,
          transparent: true,
          opacity: 0.95,
        });
        disposables.push(geo2, mat2);
        group.add(new THREE.Line(geo2, mat2));
        markers.push(latLonToVec3(arc.proxyLat!, arc.proxyLon!, GLOBE_RADIUS + 0.02));
      } else {
        const pts = buildArcPoints(
          arc.originLat,
          arc.originLon,
          arc.targetLat,
          arc.targetLon,
          0.16
        );
        const geo = new THREE.BufferGeometry().setFromPoints(pts);
        const mat = new THREE.LineBasicMaterial({
          color: isAlert ? 0xef4444 : isDark ? 0x38bdf8 : 0x0369a1,
          transparent: true,
          opacity: 0.9,
        });
        disposables.push(geo, mat);
        group.add(new THREE.Line(geo, mat));
      }
      markers.push(latLonToVec3(arc.targetLat, arc.targetLon, GLOBE_RADIUS + 0.02));
    }

    if (markers.length > 0) {
      const mPositions = new Float32Array(markers.length * 3);
      markers.forEach((v, idx) => {
        mPositions[idx * 3] = v.x;
        mPositions[idx * 3 + 1] = v.y;
        mPositions[idx * 3 + 2] = v.z;
      });
      const mGeo = new THREE.BufferGeometry();
      mGeo.setAttribute("position", new THREE.BufferAttribute(mPositions, 3));
      const mMat = new THREE.PointsMaterial({
        color: isDark ? 0x38bdf8 : 0x0284c7,
        size: 0.08,
      });
      disposables.push(mGeo, mMat);
      group.add(new THREE.Points(mGeo, mMat));
    }

    arcDisposablesRef.current = disposables;
  }, [arcGeometryKey, theme]);

  return (
    <section
      aria-label="Three.js 3D 全球流向航线"
      style={{
        flex: 1,
        minHeight: 0,
        padding: "12px 16px",
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) 300px",
        gap: 14,
        overflow: "hidden",
      }}
    >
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
        <div
          style={{
            position: "absolute",
            top: 14,
            left: 16,
            zIndex: 4,
            pointerEvents: "none",
          }}
        >
          <h1 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>全球流向航线</h1>
          <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 2 }}>
            拖拽旋转球体，琥珀弧表示代理中转跳，青蓝弧表示目标落地段，切离视图自动释放 GPU
          </div>
        </div>

        <div
          ref={mountRef}
          style={{ width: "100%", height: "100%", cursor: "grab" }}
        />

        {selectedArc && (
          <div
            className="surface-panel"
            style={{
              position: "absolute",
              bottom: 16,
              left: 16,
              zIndex: 5,
              padding: "10px 12px",
              borderRadius: "var(--radius-inner)",
              maxWidth: 360,
              fontSize: 12.5,
            }}
          >
            <div className="mono" style={{ fontWeight: 600, color: "var(--text-primary)" }}>
              {selectedArc.targetHost}
            </div>
            <div style={{ marginTop: 3, color: "var(--text-secondary)" }}>
              {selectedArc.appName} →{" "}
              {selectedArc.proxyNode ? `代理 ${selectedArc.proxyNode} → ` : "直连 → "}
              {selectedArc.targetCountry}
            </div>
            <div className="tabular" style={{ marginTop: 4, color: "var(--flow-rx-shift)", fontWeight: 600 }}>
              ↓ {formatRate(selectedArc.rxBps)} ↑ {formatRate(selectedArc.txBps)}
            </div>
          </div>
        )}
      </div>

      <div
        className="surface-panel"
        style={{
          borderRadius: "var(--radius-outer)",
          padding: 14,
          display: "flex",
          flexDirection: "column",
          gap: 14,
          overflowY: "auto",
          minHeight: 0,
        }}
      >
        <div>
          <h2 style={{ margin: "0 0 10px", fontSize: 14, fontWeight: 600 }}>活跃目的地区</h2>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {regionStats.list.map((r) => {
              const total = r.rxBps + r.txBps;
              const pct = Math.max(4, (total / regionStats.max) * 100);
              return (
                <div key={r.country} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <div
                    className="tabular"
                    style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5 }}
                  >
                    <span style={{ fontWeight: 500 }}>{r.country}</span>
                    <span style={{ color: "var(--text-secondary)" }}>{formatRate(total)}</span>
                  </div>
                  <div style={{ height: 4, borderRadius: 2, background: "var(--bg-input)", overflow: "hidden" }}>
                    <div
                      style={{
                        width: `${pct}%`,
                        height: "100%",
                        background: "var(--flow-rx-shift)",
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 12 }}>
          <h2 style={{ margin: "0 0 8px", fontSize: 14, fontWeight: 600 }}>活跃跨区连接</h2>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {arcs.slice(0, 8).map((arc) => {
              const pol = policyLabel(arc.policyAction, arc.proxyNode);
              return (
                <button
                  key={arc.id}
                  type="button"
                  onClick={() => {
                    setSelectedArc(arc);
                    const found = logs.find((l) => l.id === arc.flowId);
                    if (found) onSelectFlow(found);
                  }}
                  style={{
                    textAlign: "left",
                    padding: "8px 9px",
                    borderRadius: "var(--radius-inner)",
                    border:
                      selectedArc?.id === arc.id
                        ? "1px solid var(--flow-rx-shift)"
                        : "1px solid var(--border-subtle)",
                    background: "var(--bg-elevated)",
                    cursor: "pointer",
                    color: "var(--text-primary)",
                  }}
                >
                  <div
                    className="mono"
                    style={{
                      fontSize: 12.5,
                      fontWeight: 600,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {arc.targetHost}
                  </div>
                  <div
                    className="tabular"
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      marginTop: 2,
                      fontSize: 11.5,
                      color: "var(--text-secondary)",
                    }}
                  >
                    <span style={{ color: pol.colorVar }}>{pol.title} {arc.targetCountry}</span>
                    <span>{formatRate(arc.rxBps + arc.txBps)}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
