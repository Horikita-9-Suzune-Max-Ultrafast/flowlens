import type {
  AiExplainResponse,
  AppSettings,
  DesktopStatus,
  FirewallRuleItem,
  FlowSnapshotFrame,
  LogEventKind,
  LogQueryResponse,
  MaintenanceResponse,
  PolicyAction,
  ResetTodayResponse,
  RuntimeMetrics,
  SemanticRuleInfo,
  TimelineBucket,
} from "../types/flowlens";

const DEFAULT_DEV_TOKEN = "flowlens-dev-local-token";

export const DEFAULT_APP_SETTINGS: AppSettings = {
  theme: "light",
  rateUnit: "bytes",
  motionMode: "smooth",
  ecgSmoothing: "balanced",
  activeIntervalMs: 1000,
  backgroundIntervalMs: 2000,
  closeToTray: true,
  trayDestroyWebview: true,
  launchAtStartup: false,
  logRetentionDays: 7,
  jsonlArchiveEnabled: false,
};

interface TauriInternals {
  invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  transformCallback?: (callback: (payload: unknown) => void, once?: boolean) => number;
}

function getTauriInternals(): TauriInternals | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__ ?? null;
}

export function isTauriDesktop(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || window.location.hostname === "tauri.localhost")
  );
}

function apiBase(): string {
  return isTauriDesktop() ? "http://127.0.0.1:17920" : "";
}

function wsOrigin(): string {
  if (isTauriDesktop()) return "ws://127.0.0.1:17920";
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}`;
}

export function getAuthToken(): string {
  const params = new URLSearchParams(window.location.search);
  const urlToken = params.get("token");
  if (urlToken) {
    sessionStorage.setItem("flowlens_token", urlToken);
    return urlToken;
  }
  return sessionStorage.getItem("flowlens_token") || DEFAULT_DEV_TOKEN;
}

function authHeaders(): HeadersInit {
  return {
    "Content-Type": "application/json",
    "X-FlowLens-Token": getAuthToken(),
  };
}

/**
 * Safely subscribes to a Tauri v2 window/app event via `__TAURI_INTERNALS__` without
 * requiring `@tauri-apps/api` bundle overhead. No-ops gracefully in ordinary browsers.
 */
function listenTauriEvent<T = unknown>(
  event: string,
  handler: (payload: T) => void
): () => void {
  const internals = getTauriInternals();
  if (!internals?.invoke || !internals?.transformCallback) {
    return () => {};
  }
  let eventId: number | null = null;
  let disposed = false;

  try {
    const cbId = internals.transformCallback((raw: unknown) => {
      if (disposed) return;
      const envelope = raw as { payload?: T } | null | undefined;
      const payload =
        envelope && typeof envelope === "object" && "payload" in envelope
          ? (envelope.payload as T)
          : (raw as T);
      handler(payload);
    });
    internals
      .invoke<number>("plugin:event|listen", {
        event,
        target: { kind: "Any" },
        handler: cbId,
      })
      .then((id) => {
        if (disposed) {
          internals.invoke?.("plugin:event|unlisten", { event, eventId: id }).catch(() => {});
        } else {
          eventId = id;
        }
      })
      .catch(() => {
        // Event plugin permission unavailable; fallback to document.visibilitychange
      });
  } catch {
    // Ignore in browser mode
  }

  return () => {
    disposed = true;
    if (eventId !== null) {
      internals.invoke?.("plugin:event|unlisten", { event, eventId }).catch(() => {});
    }
  };
}

export async function windowMinimize(): Promise<void> {
  const internals = getTauriInternals();
  if (!internals?.invoke) return;
  try {
    await internals.invoke("window_minimize");
  } catch {
    await internals.invoke("plugin:window|minimize", { label: "main" }).catch(() => {});
  }
}

export async function windowToggleMaximize(): Promise<boolean> {
  const internals = getTauriInternals();
  if (!internals?.invoke) return false;
  try {
    return await internals.invoke<boolean>("window_toggle_maximize");
  } catch {
    await internals.invoke("plugin:window|toggle_maximize", { label: "main" }).catch(() => {});
    return getWindowMaximized();
  }
}

export async function windowClose(): Promise<void> {
  const internals = getTauriInternals();
  if (!internals?.invoke) return;
  try {
    await internals.invoke("window_close");
  } catch {
    await internals.invoke("plugin:window|close", { label: "main" }).catch(() => {});
  }
}

export async function windowStartDragging(): Promise<void> {
  const internals = getTauriInternals();
  if (!internals?.invoke) return;
  try {
    await internals.invoke("window_start_dragging");
  } catch {
    await internals.invoke("plugin:window|start_dragging", { label: "main" }).catch(() => {});
  }
}

export async function getWindowMaximized(): Promise<boolean> {
  const internals = getTauriInternals();
  if (!internals?.invoke) return false;
  try {
    return Boolean(await internals.invoke<boolean>("window_is_maximized"));
  } catch {
    return false;
  }
}

export function listenWindowMaximized(handler: (maximized: boolean) => void): () => void {
  return listenTauriEvent<boolean>("flowlens://window-maximized", (val) => {
    handler(Boolean(val));
  });
}

/**
 * Visibility-aware lightweight WebSocket stream.
 * Automatically suspends and closes WS when the page is hidden or Tauri minimizes
 * to tray (`flowlens://window-hidden`), allowing `flowlens-server` to drop into
 * ultra-low-CPU background collection mode; reconnects immediately when visible again.
 */
export function createStreamSocket(
  onFrame: (frame: FlowSnapshotFrame) => void,
  onStatus: (connected: boolean) => void
): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let suspended = typeof document !== "undefined" && document.hidden;
  let timer: number | undefined;

  const clearReconnect = () => {
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
    }
  };

  const connect = () => {
    if (closed || suspended) return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    clearReconnect();

    const url = `${wsOrigin()}/ws/stream?token=${encodeURIComponent(getAuthToken())}`;
    const socket = new WebSocket(url);
    ws = socket;

    socket.onopen = () => {
      if (ws === socket && !closed && !suspended) {
        onStatus(true);
      }
    };
    socket.onmessage = (ev) => {
      if (closed || suspended) return;
      try {
        const frame = JSON.parse(ev.data) as FlowSnapshotFrame;
        onFrame(frame);
      } catch {
        // Ignore malformed frame
      }
    };
    socket.onclose = () => {
      if (ws === socket) {
        ws = null;
      }
      onStatus(false);
      if (!closed && !suspended) {
        clearReconnect();
        timer = window.setTimeout(connect, 1200);
      }
    };
    socket.onerror = () => {
      socket.close();
    };
  };

  const suspend = () => {
    if (suspended) return;
    suspended = true;
    clearReconnect();
    if (ws) {
      const active = ws;
      ws = null;
      active.close();
    }
    onStatus(false);
  };

  const resume = () => {
    if (closed) return;
    if (!suspended && ws && ws.readyState === WebSocket.OPEN) return;
    suspended = false;
    connect();
  };

  const onVisibilityChange = () => {
    if (document.hidden) {
      suspend();
    } else {
      resume();
    }
  };

  document.addEventListener("visibilitychange", onVisibilityChange);
  const unlistenHidden = listenTauriEvent("flowlens://window-hidden", suspend);
  const unlistenShown = listenTauriEvent("flowlens://window-shown", resume);

  if (!suspended) {
    connect();
  }

  return () => {
    closed = true;
    clearReconnect();
    document.removeEventListener("visibilitychange", onVisibilityChange);
    unlistenHidden();
    unlistenShown();
    if (ws) {
      ws.close();
      ws = null;
    }
  };
}

export async function fetchTimeline(): Promise<TimelineBucket[]> {
  const res = await fetch(`${apiBase()}/api/v1/timeline`, { headers: authHeaders() });
  if (!res.ok) return [];
  return res.json();
}

export async function fetchSettings(): Promise<AppSettings> {
  const res = await fetch(`${apiBase()}/api/v1/settings`, { headers: authHeaders() });
  if (!res.ok) return { ...DEFAULT_APP_SETTINGS };
  const data = (await res.json()) as Partial<AppSettings>;
  return { ...DEFAULT_APP_SETTINGS, ...data };
}

export async function saveSettings(settings: AppSettings): Promise<AppSettings> {
  const res = await fetch(`${apiBase()}/api/v1/settings`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify(settings),
  });
  if (!res.ok) {
    throw new Error((await res.text()) || "保存配置失败");
  }
  const data = (await res.json()) as Partial<AppSettings>;
  return { ...DEFAULT_APP_SETTINGS, ...settings, ...data };
}

export async function fetchRuntimeMetrics(): Promise<RuntimeMetrics> {
  const res = await fetch(`${apiBase()}/api/v1/stats/runtime`, { headers: authHeaders() });
  if (!res.ok) {
    throw new Error("获取采集引擎运行指标失败");
  }
  return res.json();
}

export async function resetTodayTotals(): Promise<ResetTodayResponse> {
  const res = await fetch(`${apiBase()}/api/v1/totals/reset`, {
    method: "POST",
    headers: authHeaders(),
  });
  if (!res.ok) {
    throw new Error((await res.text()) || "重置今日统计失败");
  }
  return res.json();
}

export async function runLogMaintenance(): Promise<MaintenanceResponse> {
  const res = await fetch(`${apiBase()}/api/v1/logs/maintenance`, {
    method: "POST",
    headers: authHeaders(),
  });
  if (!res.ok) {
    throw new Error((await res.text()) || "执行数据库维护失败");
  }
  return res.json();
}

export async function getDesktopStatus(): Promise<DesktopStatus> {
  const internals = getTauriInternals();
  if (!internals?.invoke) {
    return {
      isTauri: false,
      launchAtStartup: false,
      closeToTray: true,
      trayDestroyWebview: true,
      autoElevateTask: false,
      autoElevateTaskPathMismatch: false,
    };
  }
  try {
    const status = await internals.invoke<DesktopStatus>("get_desktop_status");
    return {
      isTauri: true,
      launchAtStartup: Boolean(status?.launchAtStartup),
      closeToTray: status?.closeToTray ?? true,
      trayDestroyWebview: status?.trayDestroyWebview ?? true,
      autoElevateTask: Boolean(status?.autoElevateTask),
      autoElevateTaskPathMismatch: Boolean(status?.autoElevateTaskPathMismatch),
    };
  } catch {
    return {
      isTauri: isTauriDesktop(),
      launchAtStartup: false,
      closeToTray: true,
      trayDestroyWebview: true,
      autoElevateTask: false,
      autoElevateTaskPathMismatch: false,
    };
  }
}

export async function setAutoElevateTask(enabled: boolean): Promise<DesktopStatus> {
  const internals = getTauriInternals();
  if (!internals?.invoke) {
    throw new Error("仅 FlowLens 桌面客户端支持配置 Windows 计划任务自动提权");
  }
  const status = await internals.invoke<DesktopStatus>("set_auto_elevate_task", {
    enabled,
  });
  return {
    isTauri: true,
    launchAtStartup: Boolean(status?.launchAtStartup),
    closeToTray: status?.closeToTray ?? true,
    trayDestroyWebview: status?.trayDestroyWebview ?? true,
    autoElevateTask: Boolean(status?.autoElevateTask),
    autoElevateTaskPathMismatch: Boolean(status?.autoElevateTaskPathMismatch),
  };
}

export async function applyDesktopPrefs(prefs: {
  launchAtStartup: boolean;
  closeToTray: boolean;
  trayDestroyWebview: boolean;
}): Promise<{ applied: boolean; error?: string }> {
  const internals = getTauriInternals();
  if (!internals?.invoke) {
    return { applied: false };
  }
  try {
    await internals.invoke("apply_desktop_prefs", {
      launchAtStartup: prefs.launchAtStartup,
      closeToTray: prefs.closeToTray,
      trayDestroyWebview: prefs.trayDestroyWebview,
    });
    return { applied: true };
  } catch (err) {
    return {
      applied: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function queryLogs(params: {
  q?: string;
  policy?: PolicyAction | "all";
  kind?: LogEventKind | "all";
  process?: string;
  riskOnly?: boolean;
  limit?: number;
}): Promise<LogQueryResponse> {
  const sp = new URLSearchParams();
  if (params.q) sp.set("q", params.q);
  if (params.policy && params.policy !== "all") sp.set("policy", params.policy);
  if (params.kind && params.kind !== "all") sp.set("kind", params.kind);
  if (params.process) sp.set("process", params.process);
  if (params.riskOnly) sp.set("riskOnly", "true");
  sp.set("limit", String(params.limit ?? 300));

  const res = await fetch(`${apiBase()}/api/v1/logs?${sp.toString()}`, { headers: authHeaders() });
  if (!res.ok) throw new Error("查询持久化日志失败");
  return res.json();
}

export function buildExportUrl(
  format: "csv" | "jsonl" | "md",
  filters: { q?: string; policy?: PolicyAction | "all"; riskOnly?: boolean }
): string {
  const sp = new URLSearchParams();
  sp.set("format", format);
  sp.set("token", getAuthToken());
  if (filters.q) sp.set("q", filters.q);
  if (filters.policy && filters.policy !== "all") sp.set("policy", filters.policy);
  if (filters.riskOnly) sp.set("riskOnly", "true");
  return `${apiBase()}/api/v1/logs/export?${sp.toString()}`;
}

export async function switchCollectorMode(mode: "live" | "replay"): Promise<void> {
  await fetch(`${apiBase()}/api/v1/mode`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ mode }),
  });
}

export async function requestElevation(): Promise<{
  alreadyElevated?: boolean;
  elevating?: boolean;
  message?: string;
}> {
  const internals = getTauriInternals();
  if (internals?.invoke) {
    await internals.invoke<boolean>("elevate_collector");
    return {
      elevating: true,
      message: "正在切换至高权限 ETW 采集引擎，约 1.5 秒后自动无缝重连。",
    };
  }
  const res = await fetch(`${apiBase()}/api/v1/elevate`, {
    method: "POST",
    headers: authHeaders(),
  });
  if (!res.ok) {
    throw new Error(await res.text());
  }
  return res.json();
}

export async function updateProxyConfig(endpoint: string, secret?: string): Promise<void> {
  await fetch(`${apiBase()}/api/v1/proxy/config`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ endpoint, secret: secret || null }),
  });
}

export async function fetchRules(): Promise<SemanticRuleInfo[]> {
  const res = await fetch(`${apiBase()}/api/v1/rules`, { headers: authHeaders() });
  if (!res.ok) return [];
  return res.json();
}

export async function fetchFirewallRules(): Promise<FirewallRuleItem[]> {
  const res = await fetch(`${apiBase()}/api/v1/firewall`, { headers: authHeaders() });
  if (!res.ok) return [];
  return res.json();
}

export async function blockProcess(
  processName: string,
  exePath: string,
  reason?: string
): Promise<FirewallRuleItem> {
  const res = await fetch(`${apiBase()}/api/v1/firewall/block`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ processName, exePath, reason }),
  });
  if (!res.ok) {
    throw new Error(await res.text());
  }
  return res.json();
}

export async function unblockRule(ruleName: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/v1/firewall/${encodeURIComponent(ruleName)}`, {
    method: "DELETE",
    headers: authHeaders(),
  });
  if (!res.ok) {
    throw new Error(await res.text());
  }
}

export async function explainFlowWithAi(
  flowId: string,
  provider: "offline-heuristic" | "ollama",
  endpoint?: string,
  model?: string
): Promise<AiExplainResponse> {
  const res = await fetch(`${apiBase()}/api/v1/ai/explain`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ flowId, provider, endpoint, model }),
  });
  if (!res.ok) {
    throw new Error(await res.text());
  }
  return res.json();
}
