import { describe, expect, it } from "vitest";
import type { TrafficLogEntry } from "../types/flowlens";
import { collapseLogRows, formatBytes, formatRate } from "./format";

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
  it("formats bytes and rates accurately", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatRate(1_048_576 * 14.8)).toBe("14.8 MB/s");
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
