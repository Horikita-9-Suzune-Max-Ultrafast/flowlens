import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import {
  DEFAULT_APP_SETTINGS,
  applyDesktopPrefs,
  createStreamSocket,
  fetchSettings,
  fetchTimeline,
  getDesktopStatus,
  requestElevation,
  saveSettings,
  switchCollectorMode,
} from "./api/client";
import { FlowInspectorDrawer } from "./inspector/FlowInspectorDrawer";
import { AppRankingLens } from "./lenses/AppRankingLens";
import { LogCenterLens } from "./lenses/LogCenterLens";
import { RulesAndGuardLens } from "./lenses/RulesAndGuardLens";
import { SankeyRiverLens } from "./lenses/SankeyRiverLens";
import { SettingsLens } from "./lenses/SettingsLens";
import { SwimlaneEcgLens } from "./lenses/SwimlaneEcgLens";
import { LeftRail } from "./shell/LeftRail";
import { LiveLogDock } from "./shell/LiveLogDock";
import { TimelineScrubber } from "./shell/TimelineScrubber";
import { TopBar } from "./shell/TopBar";
import type {
  ActiveLens,
  AppSettings,
  DesktopStatus,
  FlowSnapshotFrame,
  ResolvedTheme,
  ThemePreference,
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

const LENS_SHORTCUT_MAP: Record<string, ActiveLens> = {
  "1": "ranking",
  "2": "sankey",
  "3": "logs",
  "4": "swimlanes",
  "5": "globe",
  "6": "rules",
  "7": "settings",
};

function loadInitialSettings(): AppSettings {
  try {
    const raw = localStorage.getItem("flowlens_settings_v2");
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      return { ...DEFAULT_APP_SETTINGS, ...parsed };
    }
    const savedTheme = localStorage.getItem("flowlens_theme_v2");
    const theme: ThemePreference =
      savedTheme === "dark" || savedTheme === "system" ? savedTheme : "light";
    return { ...DEFAULT_APP_SETTINGS, theme };
  } catch {
    return { ...DEFAULT_APP_SETTINGS };
  }
}

function resolveThemePref(pref: ThemePreference, systemDark: boolean): ResolvedTheme {
  if (pref === "system") return systemDark ? "dark" : "light";
  return pref === "dark" ? "dark" : "light";
}

export function App() {
  const [settings, setSettings] = useState<AppSettings>(loadInitialSettings);
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== "undefined" && window.matchMedia
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : false
  );
  const [desktopStatus, setDesktopStatus] = useState<DesktopStatus>({
    isTauri: false,
    launchAtStartup: false,
    closeToTray: true,
    trayDestroyWebview: true,
  });
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsFeedback, setSettingsFeedback] = useState<string | null>(null);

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

  const resolvedTheme = resolveThemePref(settings.theme, systemDark);

  // Sync OS color-scheme listener for "system" theme preference
  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // Apply data-theme, data-motion & cache pre-paint localStorage keys
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", resolvedTheme);
    document.documentElement.style.backgroundColor =
      resolvedTheme === "dark" ? "#0b0d11" : "#f7f8fa";
    document.documentElement.setAttribute("data-motion", settings.motionMode);
    try {
      localStorage.setItem("flowlens_theme_v2", settings.theme);
      localStorage.setItem("flowlens_motion_v2", settings.motionMode);
      localStorage.setItem("flowlens_settings_v2", JSON.stringify(settings));
    } catch {
      // ignore quota errors
    }
  }, [resolvedTheme, settings]);

  // Hydrate persisted settings from backend & Tauri desktop shell on boot
  useEffect(() => {
    let active = true;
    Promise.all([fetchSettings().catch(() => null), getDesktopStatus().catch(() => null)]).then(
      ([serverSettings, desktop]) => {
        if (!active) return;
        if (desktop) {
          setDesktopStatus(desktop);
        }
        if (serverSettings) {
          setSettings((prev) => ({
            ...prev,
            ...serverSettings,
            ...(desktop?.isTauri
              ? {
                  launchAtStartup: desktop.launchAtStartup,
                  closeToTray: desktop.closeToTray,
                  trayDestroyWebview: desktop.trayDestroyWebview,
                }
              : {}),
          }));
        }
      }
    );
    return () => {
      active = false;
    };
  }, []);

  // Initial timeline + visibility-aware WebSocket stream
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

  // Global keyboard shortcuts: 1-7 switch lens, Esc closes inspector drawer
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "Escape") {
        setSelectedLog(null);
        return;
      }
      const el = document.activeElement as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el?.isContentEditable) {
        return;
      }
      const targetLens = LENS_SHORTCUT_MAP[e.key];
      if (targetLens) {
        e.preventDefault();
        setActiveLens(targetLens);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleUpdateSettings = useCallback(
    async (patch: Partial<AppSettings>) => {
      const next: AppSettings = { ...settings, ...patch };
      setSettings(next);
      setSavingSettings(true);
      setSettingsFeedback(null);

      try {
        await saveSettings(next);
        const desktopChanged =
          patch.launchAtStartup !== undefined ||
          patch.closeToTray !== undefined ||
          patch.trayDestroyWebview !== undefined;
        if (desktopChanged && desktopStatus.isTauri) {
          const res = await applyDesktopPrefs({
            launchAtStartup: next.launchAtStartup,
            closeToTray: next.closeToTray,
            trayDestroyWebview: next.trayDestroyWebview,
          });
          if (res.applied) {
            setDesktopStatus((prev) => ({
              ...prev,
              launchAtStartup: next.launchAtStartup,
              closeToTray: next.closeToTray,
              trayDestroyWebview: next.trayDestroyWebview,
            }));
          } else if (res.error) {
            setSettingsFeedback(`桌面壳同步警告：${res.error}`);
            return;
          }
        }
        setSettingsFeedback("配置已实时生效");
      } catch (err) {
        setSettingsFeedback(err instanceof Error ? err.message : "保存配置失败");
      } finally {
        setSavingSettings(false);
      }
    },
    [settings, desktopStatus.isTauri]
  );

  const handleToggleTheme = useCallback(() => {
    const nextTheme: ThemePreference = resolvedTheme === "dark" ? "light" : "dark";
    void handleUpdateSettings({ theme: nextTheme });
  }, [resolvedTheme, handleUpdateSettings]);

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
        setElevateMsg(
          res.message || "请在 Windows UAC 弹窗点击「是」，约 1.5 秒后自动无缝重连。"
        );
      }
    } catch (err) {
      setElevating(false);
      setElevateMsg(err instanceof Error ? err.message : "提权请求被取消");
    }
  };

  const handleTodayReset = useCallback(() => {
    setFrame((prev) =>
      prev
        ? {
            ...prev,
            totalRxBytes: 0,
            totalTxBytes: 0,
            todayRecordedSecs: 0,
            appRankings: prev.appRankings.map((r) => ({
              ...r,
              rxBytes: 0,
              txBytes: 0,
            })),
          }
        : prev
    );
  }, []);

  const recentLogs = frame?.recentLogs ?? [];
  const showScrubber = activeLens !== "rules" && activeLens !== "settings";
  const showBottomLogDock =
    activeLens !== "logs" && activeLens !== "rules" && activeLens !== "settings";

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
        todayRecordedSecs={frame?.todayRecordedSecs ?? 0}
        activeConnections={frame?.activeConnections ?? 0}
        theme={resolvedTheme}
        rateUnit={settings.rateUnit}
        activeLens={activeLens}
        onToggleTheme={handleToggleTheme}
        onSwitchMode={handleSwitchMode}
        onRequestElevate={handleRequestElevate}
        onOpenProxySettings={() => setActiveLens("rules")}
        onOpenSettings={() => setActiveLens("settings")}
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
            theme={resolvedTheme}
            rateUnit={settings.rateUnit}
            ecgSmoothing={settings.ecgSmoothing}
            motionMode={settings.motionMode}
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
            todayRecordedSecs={frame?.todayRecordedSecs ?? 0}
            activeConnections={frame?.activeConnections ?? 0}
            mode={frame?.mode ?? "ipHelperFallback"}
            isElevated={frame?.isElevated ?? false}
            elevating={elevating}
            elevateMsg={elevateMsg}
            rateUnit={settings.rateUnit}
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
            theme={resolvedTheme}
            rateUnit={settings.rateUnit}
            motionMode={settings.motionMode}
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

        {activeLens === "swimlanes" && (
          <SwimlaneEcgLens
            buckets={timeline}
            theme={resolvedTheme}
            rateUnit={settings.rateUnit}
            ecgSmoothing={settings.ecgSmoothing}
            motionMode={settings.motionMode}
          />
        )}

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
              theme={resolvedTheme}
              rateUnit={settings.rateUnit}
              motionMode={settings.motionMode}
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

        {activeLens === "settings" && (
          <SettingsLens
            settings={settings}
            desktopStatus={desktopStatus}
            saving={savingSettings}
            saveFeedback={settingsFeedback}
            onUpdateSettings={handleUpdateSettings}
            onTodayReset={handleTodayReset}
          />
        )}

        {showBottomLogDock && (
          <LiveLogDock
            logs={recentLogs}
            rateUnit={settings.rateUnit}
            filterProcess={dockFilterProcess}
            onClearFilter={() => setDockFilterProcess(null)}
            onSelectLog={setSelectedLog}
            onOpenFullLogCenter={() => setActiveLens("logs")}
          />
        )}
      </main>

      <FlowInspectorDrawer
        entry={selectedLog}
        rateUnit={settings.rateUnit}
        onClose={() => setSelectedLog(null)}
        onFirewallUpdated={() => setFwRefreshNonce((n) => n + 1)}
      />
    </div>
  );
}

export default App;
