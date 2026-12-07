import { describe, expect, it } from "vitest";
import type { TrafficLogEntry } from "../types/flowlens";
import { collapseLogRows, formatBytes, formatRate, formatRecordingDuration } from "./format";

function makeLog(id: string, ts: number, host: string): TrafficLogEntry {
  return {
    id,
    timestampMs: ts,
    kind: "proxyRoute",
    protocol: "TCP",
    status: "rejected",
    policyAction: "reject",
    routeChannel: "规则拦截 REJECT",
    proxyNode: null,
    matchedRule: "AND(ProcessName,DomainSuffix)",
    matchedRuleSummary: "组合规则 进程+域名",
    process: {
      pid: 16210,
      name: "language_server.exe",
      displayName: "Antigravity 语言服务",
      signed: true,
      iconKey: "ai",
    },
    localAddr: "198.18.0.1",
    localPort: 64529,
    remoteHost: host,
    remoteIp: "142.250.199.46",
    remotePort: 443,
    serviceName: "Google 遥测接口",
    category: "adsAndTrackers",
    humanSummary: "已被拦截",
    rxBytes: 0,
    txBytes: 0,
    rxBps: 0,
    txBps: 0,
    durationMs: 10,
    geo: {
      countryCode: "SG",
      countryName: "新加坡",
      lat: 1.35,
      lon: 103.82,
    },
    riskLevel: "normal",
    riskReasons: [],
  };
}

describe("formatters and log spam collapsing", () => {
  it("formats bytes and byte-based rates accurately", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatRate(0)).toBe("0 B/s");
    expect(formatRate(512)).toBe("512 B/s");
    expect(formatRate(2048)).toBe("2.0 KB/s");
    expect(formatRate(1_048_576 * 14.8)).toBe("14.8 MB/s");
    expect(formatRate(1_048_576 * 14.8, "bytes")).toBe("14.8 MB/s");
  });

  it("formats bit-based rates accurately across bps/Kbps/Mbps/Gbps", () => {
    expect(formatRate(0, "bits")).toBe("0 bps");
    expect(formatRate(100, "bits")).toBe("800 bps");
    expect(formatRate(125_000, "bits")).toBe("1.0 Mbps");
    expect(formatRate(12_500, "bits")).toBe("100.0 Kbps");
    expect(formatRate(125_000_000, "bits")).toBe("1.00 Gbps");
  });

  it("formats daily recording duration cleanly", () => {
    expect(formatRecordingDuration(0)).toBe("< 1分钟");
    expect(formatRecordingDuration(45)).toBe("< 1分钟");
    expect(formatRecordingDuration(60)).toBe("1分钟");
    expect(formatRecordingDuration(18 * 60)).toBe("18分钟");
    expect(formatRecordingDuration(3600)).toBe("1小时");
    expect(formatRecordingDuration(2 * 3600 + 15 * 60)).toBe("2小时15分");
  });

  it("collapses burst duplicate REJECT logs into ×3 while preserving occurrences", () => {
    const items = [
      makeLog("a", 1000, "play.googleapis.com"),
      makeLog("b", 1200, "play.googleapis.com"),
      makeLog("c", 1500, "play.googleapis.com"),
      makeLog("d", 1600, "github.com"),
    ];
    const collapsed = collapseLogRows(items, true);
    expect(collapsed).toHaveLength(2);
    expect(collapsed[0].count).toBe(3);
    expect(collapsed[0].latest.timestampMs).toBe(1500);
    expect(collapsed[0].occurrences).toHaveLength(3);
  });
});
