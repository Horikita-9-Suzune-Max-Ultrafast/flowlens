import type {
  PolicyAction,
  RateUnit,
  RiskLevel,
  SemanticCategory,
  TrafficLogEntry,
} from "../types/flowlens";

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1_073_741_824) return `${(bytes / 1_073_741_824).toFixed(2)} GB`;
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

export function formatRate(bps: number, unit: RateUnit = "bytes"): string {
  if (unit === "bits") {
    if (!Number.isFinite(bps) || bps <= 0) return "0 bps";
    const bitsPerSec = bps * 8;
    if (bitsPerSec >= 1_000_000_000) return `${(bitsPerSec / 1_000_000_000).toFixed(2)} Gbps`;
    if (bitsPerSec >= 1_000_000) return `${(bitsPerSec / 1_000_000).toFixed(1)} Mbps`;
    if (bitsPerSec >= 1_000) return `${(bitsPerSec / 1_000).toFixed(1)} Kbps`;
    return `${Math.round(bitsPerSec)} bps`;
  }
  if (!Number.isFinite(bps) || bps <= 0) return "0 B/s";
  if (bps >= 1_073_741_824) return `${(bps / 1_073_741_824).toFixed(2)} GB/s`;
  if (bps >= 1_048_576) return `${(bps / 1_048_576).toFixed(1)} MB/s`;
  if (bps >= 1024) return `${(bps / 1024).toFixed(1)} KB/s`;
  return `${Math.round(bps)} B/s`;
}

export function formatRecordingDuration(secs: number): string {
  if (!Number.isFinite(secs) || secs < 60) return "< 1分钟";
  const totalMins = Math.floor(secs / 60);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours === 0) return `${mins}分钟`;
  if (mins === 0) return `${hours}小时`;
  return `${hours}小时${mins}分`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "瞬时";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}m ${rem}s`;
}

export function formatClock(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function policyLabel(
  action: PolicyAction,
  proxyNode?: string | null
): { title: string; sub: string; colorVar: string } {
  switch (action) {
    case "reject":
      return { title: "拦截", sub: "REJECT", colorVar: "var(--flow-reject)" };
    case "proxy":
      return {
        title: "代理",
        sub: proxyNode || "默认节点",
        colorVar: "var(--flow-rx-shift)",
      };
    case "direct":
      return { title: "直连", sub: "DIRECT", colorVar: "var(--flow-direct)" };
    case "local":
      return { title: "本机", sub: "LOCAL", colorVar: "var(--flow-local)" };
  }
}

export function categoryLabel(cat: SemanticCategory): string {
  const map: Record<SemanticCategory, string> = {
    webBrowsing: "网页浏览",
    devAndAi: "开发与 AI 服务",
    softwareUpdate: "软件与游戏更新",
    mediaStreaming: "音视频流媒体",
    messagingSocial: "即时通讯与社交",
    cloudStorage: "云同步与网盘",
    systemTelemetry: "系统后台与遥测",
    localNetwork: "局域网与本机环回",
    adsAndTrackers: "广告与追踪上报",
    unknownOutbound: "未知外联",
  };
  return map[cat] ?? cat;
}

export function riskLabel(level: RiskLevel): string {
  switch (level) {
    case "high":
      return "高风险";
    case "medium":
      return "中度异常";
    case "low":
      return "遥测提示";
    default:
      return "正常";
  }
}

export interface CollapsedLogRow {
  key: string;
  latest: TrafficLogEntry;
  count: number;
  totalRxBytes: number;
  totalTxBytes: number;
  occurrences: TrafficLogEntry[];
}

/**
 * Smart duplicate-spam collapser (e.g., 3 identical `language_server.exe -> play.googleapis.com:443 REJECT`
 * events within a burst collapse into one crisp row with `×3` count, expandable on click).
 */
export function collapseLogRows(entries: TrafficLogEntry[], enabled: boolean): CollapsedLogRow[] {
  if (!enabled) {
    return entries.map((e) => ({
      key: `${e.id}-${e.timestampMs}`,
      latest: e,
      count: 1,
      totalRxBytes: e.rxBytes,
      totalTxBytes: e.txBytes,
      occurrences: [e],
    }));
  }

  const grouped = new Map<string, CollapsedLogRow>();
  const order: string[] = [];

  for (const e of entries) {
    const groupKey = `${e.process.name}|${e.remoteHost}:${e.remotePort}|${e.policyAction}|${e.proxyNode ?? ""}|${e.kind}`;
    const existing = grouped.get(groupKey);
    if (!existing) {
      grouped.set(groupKey, {
        key: groupKey,
        latest: e,
        count: 1,
        totalRxBytes: e.rxBytes,
        totalTxBytes: e.txBytes,
        occurrences: [e],
      });
      order.push(groupKey);
    } else {
      existing.count += 1;
      existing.totalRxBytes = Math.max(existing.totalRxBytes, e.rxBytes);
      existing.totalTxBytes = Math.max(existing.totalTxBytes, e.txBytes);
      if (e.timestampMs > existing.latest.timestampMs) {
        existing.latest = e;
      }
      if (existing.occurrences.length < 25) {
        existing.occurrences.push(e);
      }
    }
  }

  return order.map((k) => grouped.get(k)!);
}
