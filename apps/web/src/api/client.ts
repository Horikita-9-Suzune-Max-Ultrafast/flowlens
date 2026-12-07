import type {
  AiExplainResponse,
  FirewallRuleItem,
  FlowSnapshotFrame,
  LogEventKind,
  LogQueryResponse,
  PolicyAction,
  SemanticRuleInfo,
  TimelineBucket,
} from "../types/flowlens";

const DEFAULT_DEV_TOKEN = "flowlens-dev-local-token";

function isTauriDesktop(): boolean {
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

export function createStreamSocket(
  onFrame: (frame: FlowSnapshotFrame) => void,
  onStatus: (connected: boolean) => void
): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let timer: number | undefined;

  const connect = () => {
    if (closed) return;
    const url = `${wsOrigin()}/ws/stream?token=${encodeURIComponent(getAuthToken())}`;
    ws = new WebSocket(url);

    ws.onopen = () => onStatus(true);
    ws.onmessage = (ev) => {
      try {
        const frame = JSON.parse(ev.data) as FlowSnapshotFrame;
        onFrame(frame);
      } catch {
        // Ignore malformed frame
      }
    };
    ws.onclose = () => {
      onStatus(false);
      if (!closed) {
        timer = window.setTimeout(connect, 1200);
      }
    };
    ws.onerror = () => {
      ws?.close();
    };
  };

  connect();
  return () => {
    closed = true;
    if (timer) window.clearTimeout(timer);
    ws?.close();
  };
}

export async function fetchTimeline(): Promise<TimelineBucket[]> {
  const res = await fetch(`${apiBase()}/api/v1/timeline`, { headers: authHeaders() });
  if (!res.ok) return [];
  return res.json();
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
