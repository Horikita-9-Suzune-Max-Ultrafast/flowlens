import { Suspense, lazy, useEffect, useState } from "react";
import {
  createStreamSocket,
  fetchTimeline,
  requestElevation,
  switchCollectorMode,
} from "./api/client";
import { FlowInspectorDrawer } from "./inspector/FlowInspectorDrawer";
import { AppRankingLens } from "./lenses/AppRankingLens";
import { LogCenterLens } from "./lenses/LogCenterLens";
import { RulesAndGuardLens } from "./lenses/RulesAndGuardLens";
import { SankeyRiverLens } from "./lenses/SankeyRiverLens";
import { SwimlaneEcgLens } from "./lenses/SwimlaneEcgLens";
import { LeftRail } from "./shell/LeftRail";
import { LiveLogDock } from "./shell/LiveLogDock";
import { TimelineScrubber } from "./shell/TimelineScrubber";
import { TopBar } from "./shell/TopBar";
import type {
  ActiveLens,
  FlowSnapshotFrame,
  TimelineBucket,
  TrafficLogEntry,
} from "./types/flowlens";

// Strictly lazy-loaded Three.js 3D Globe lens — never loaded until user selects "全球航线"
const GlobalGlobeLens = lazy(() => import("./lenses/GlobalGlobeLens"));

const EMPTY_PROXY = {
  connected: false,
  provider: "Clash Verge / Mihomo",
  endpoint: "auto",
  activeProxiedFlows: 0,
};

export function App() {
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    const saved = localStorage.getItem("flowlens_theme");
    return saved === "light" ? "light" : "dark";
  });
  const [activeLens, setActiveLens] = useState<ActiveLens>("ranking");
  const [wsConnected, setWsConnected] = useState(false);
  const [frame, setFrame] = useState<FlowSnapshotFrame | null>(null);
  const [timeline, setTimeline] = useState<TimelineBucket[]>([]);
  const [scrubIndex, setScrubIndex] = useState<number | null>(null);
  const [selectedLog, setSelectedLog] = useState<TrafficLogEntry | null>(null);
  const [dockFilterProcess, setDockFilterProcess] = useState<string | null>(null);
  const [logSearchSeed, setLogSearchSeed] = useState<string>("");
  const [fwRefreshNonce, setFwRefreshNonce] = useState(0);
  const [elevating, setElevating] = useState(false);
  const [elevateMsg, setElevateMsg] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("flowlens_theme", theme);
  }, [theme]);

  useEffect(() => {
    fetchTimeline()
      .then((list) => {
        if (list.length > 0) setTimeline(list);
      })
      .catch(() => {});

    const dispose = createStreamSocket(
      (nextFrame) => {
        setFrame(nextFrame);
        if (nextFrame.isElevated) {
          setElevating(false);
          setElevateMsg(null);
        }
        setTimeline((prev) => {
          const next = [...prev, nextFrame.timelinePoint];
          return next.length > 180 ? next.slice(next.length - 180) : next;
        });
      },
      (connected) => setWsConnected(connected)
    );
    return dispose;
  }, []);

  const handleSwitchMode = async (mode: "live" | "replay") => {
    await switchCollectorMode(mode);
    setSelectedLog(null);
    setScrubIndex(null);
  };

  const handleRequestElevate = async () => {
    setElevating(true);
    setElevateMsg(null);
    try {
      const res = await requestElevation();
      if (res.alreadyElevated) {
        setElevating(false);
      } else {
        setElevateMsg(res.message || "请在 Windows UAC 弹窗点击「是」，约 1.5 秒后自动无缝重连。");
      }
    } catch (err) {
      setElevating(false);
      setElevateMsg(err instanceof Error ? err.message : "提权请求被取消");
    }
  };

  const recentLogs = frame?.recentLogs ?? [];
  const showScrubber = activeLens !== "rules";
  const showBottomLogDock = activeLens !== "logs" && activeLens !== "rules";

  return (
    <div className="fl-shell">
      <TopBar
        mode={frame?.mode ?? "ipHelperFallback"}
        isElevated={frame?.isElevated ?? false}
        elevating={elevating}
        wsConnected={wsConnected}
        proxyStatus={frame?.proxyStatus ?? EMPTY_PROXY}
        globalRxBps={frame?.globalRxBps ?? 0}
        globalTxBps={frame?.globalTxBps ?? 0}
        totalRxBytes={frame?.totalRxBytes ?? 0}
        totalTxBytes={frame?.totalTxBytes ?? 0}
        activeConnections={frame?.activeConnections ?? 0}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
        onSwitchMode={handleSwitchMode}
        onRequestElevate={handleRequestElevate}
        onOpenProxySettings={() => setActiveLens("rules")}
      />

      <LeftRail
        activeLens={activeLens}
        anomalyCount={frame?.activeAnomalies ?? 0}
        onSelectLens={(lens) => setActiveLens(lens)}
      />

      <main className="fl-main">
        {showScrubber && (
          <TimelineScrubber
            buckets={timeline}
            selectedIndex={scrubIndex}
            onSelectIndex={setScrubIndex}
          />
        )}

        {activeLens === "ranking" && (
          <AppRankingLens
            rankings={frame?.appRankings ?? []}
            logs={recentLogs}
            globalRxBps={frame?.globalRxBps ?? 0}
            globalTxBps={frame?.globalTxBps ?? 0}
            totalRxBytes={frame?.totalRxBytes ?? 0}
            totalTxBytes={frame?.totalTxBytes ?? 0}
            activeConnections={frame?.activeConnections ?? 0}
            mode={frame?.mode ?? "ipHelperFallback"}
            isElevated={frame?.isElevated ?? false}
            elevating={elevating}
            elevateMsg={elevateMsg}
            onRequestElevate={handleRequestElevate}
            onSelectFlow={setSelectedLog}
            onJumpToAppLogs={(procName) => {
              setLogSearchSeed(procName);
              setActiveLens("logs");
            }}
          />
        )}

        {activeLens === "sankey" && (
          <SankeyRiverLens
            graph={frame?.sankey ?? { nodes: [], links: [] }}
            logs={recentLogs}
            theme={theme}
            selectedFlowId={selectedLog?.id ?? null}
            onSelectFlow={setSelectedLog}
            onFilterProcess={setDockFilterProcess}
          />
        )}

        {activeLens === "logs" && (
          <LogCenterLens
            liveLogs={recentLogs}
            selectedFlowId={selectedLog?.id ?? null}
            initialSearch={logSearchSeed}
            onSelectLog={setSelectedLog}
          />
        )}

        {activeLens === "swimlanes" && <SwimlaneEcgLens buckets={timeline} />}

        {activeLens === "globe" && (
          <Suspense
            fallback={
              <div
                style={{
                  flex: 1,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "var(--text-secondary)",
                }}
              >
                正在按需加载 Three.js 3D 全球航线模块...
              </div>
            }
          >
            <GlobalGlobeLens
              arcs={frame?.globeArcs ?? []}
              logs={recentLogs}
              theme={theme}
              onSelectFlow={setSelectedLog}
            />
          </Suspense>
        )}

        {activeLens === "rules" && (
          <RulesAndGuardLens
            proxyStatus={frame?.proxyStatus ?? EMPTY_PROXY}
            firewallRefreshNonce={fwRefreshNonce}
          />
        )}

        {showBottomLogDock && (
          <LiveLogDock
            logs={recentLogs}
            filterProcess={dockFilterProcess}
            onClearFilter={() => setDockFilterProcess(null)}
            onSelectLog={setSelectedLog}
            onOpenFullLogCenter={() => setActiveLens("logs")}
          />
        )}
      </main>

      <FlowInspectorDrawer
        entry={selectedLog}
        onClose={() => setSelectedLog(null)}
        onFirewallUpdated={() => setFwRefreshNonce((n) => n + 1)}
      />
    </div>
  );
}

export default App;
