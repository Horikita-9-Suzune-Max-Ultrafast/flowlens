import { ArrowDown, ArrowUp, Moon, ShieldCheck, Sun } from "lucide-react";
import type { CollectorMode, ProxyAdapterStatus } from "../types/flowlens";
import { formatBytes, formatRate } from "../utils/format";

interface TopBarProps {
  mode: CollectorMode;
  isElevated: boolean;
  elevating: boolean;
  wsConnected: boolean;
  proxyStatus: ProxyAdapterStatus;
  globalRxBps: number;
  globalTxBps: number;
  totalRxBytes: number;
  totalTxBytes: number;
  activeConnections: number;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onSwitchMode: (mode: "live" | "replay") => void;
  onRequestElevate: () => void;
  onOpenProxySettings: () => void;
}

export function TopBar({
  mode,
  isElevated,
  elevating,
  wsConnected,
  proxyStatus,
  globalRxBps,
  globalTxBps,
  totalRxBytes,
  totalTxBytes,
  activeConnections,
  theme,
  onToggleTheme,
  onSwitchMode,
  onRequestElevate,
  onOpenProxySettings,
}: TopBarProps) {
  const isReplay = mode === "replayMock";

  return (
    <header className="fl-top">
      <div style={{ display: "flex", alignItems: "center", gap: 14, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 9, flexShrink: 0 }}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect
              x="2.5"
              y="2.5"
              width="19"
              height="19"
              rx="5.5"
              stroke="var(--border-strong)"
              strokeWidth="1.4"
              fill="var(--bg-elevated)"
            />
            <path
              d="M6.5 9.5C10 9.5 11.5 14.5 17.5 14.5"
              stroke="var(--flow-rx-shift)"
              strokeWidth="2.1"
              strokeLinecap="round"
            />
            <path
              d="M6.5 14.5C10.5 14.5 12 9.5 17.5 9.5"
              stroke="var(--flow-tx-base)"
              strokeWidth="1.7"
              strokeLinecap="round"
              opacity="0.9"
            />
          </svg>
          <span
            style={{
              fontSize: 16,
              fontWeight: 700,
              letterSpacing: "-0.025em",
              color: "var(--text-primary)",
            }}
          >
            FlowLens
          </span>
        </div>

        <div className="fl-segmented" role="tablist" aria-label="数据源模式">
          <button
            type="button"
            className="fl-seg-item"
            data-active={!isReplay}
            onClick={() => onSwitchMode("live")}
          >
            本机实时
          </button>
          <button
            type="button"
            className="fl-seg-item"
            data-active={isReplay}
            onClick={() => onSwitchMode("replay")}
          >
            全场景演示
          </button>
        </div>
      </div>

      {/* Live tabular numeric telemetry — deterministically hidden on <640px to prevent narrow-screen overlap */}
      <div
        className="tabular hidden sm:flex"
        style={{
          alignItems: "center",
          gap: 18,
          fontSize: 13.5,
          fontWeight: 600,
          flexShrink: 0,
        }}
      >
        <span style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "var(--flow-rx-shift)" }}>
          <ArrowDown size={14} strokeWidth={2.2} />
          {formatRate(globalRxBps)}
        </span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "var(--flow-tx-base)" }}>
          <ArrowUp size={14} strokeWidth={2.2} />
          {formatRate(globalTxBps)}
        </span>
        <span
          className="hidden md:inline"
          style={{ color: "var(--text-primary)", fontWeight: 500, fontSize: 13 }}
          title={`下行累计 ${formatBytes(totalRxBytes)} / 上行累计 ${formatBytes(totalTxBytes)}`}
        >
          累计 {formatBytes(totalRxBytes + totalTxBytes)}
        </span>
        <span
          className="hidden xl:inline"
          style={{ color: "var(--text-secondary)", fontWeight: 500, fontSize: 13 }}
        >
          活跃连接 {activeConnections}
        </span>
      </div>

      {/* Right utility group — plain typographic state (zero decorative pill clutter) */}
      <div style={{ display: "flex", alignItems: "center", gap: 14, flexShrink: 0 }}>
        <div
          className="hidden lg:flex"
          style={{ alignItems: "center", gap: 14, fontSize: 12.5, color: "var(--text-secondary)" }}
        >
          {!isReplay && !isElevated ? (
            <button
              type="button"
              className="fl-btn"
              style={{
                height: 26,
                fontSize: 12,
                borderColor: "var(--flow-rx-shift)",
                color: "var(--flow-rx-shift)",
              }}
              disabled={elevating}
              onClick={onRequestElevate}
              title="触发 Windows UAC 提权以开启 ETW 与 TCP 实时字节速率采集"
            >
              <ShieldCheck size={13} />
              {elevating ? "提权中..." : "提权采集"}
            </button>
          ) : (
            <span>
              {!wsConnected
                ? "连接重连中"
                : isReplay
                  ? "回放模拟引擎"
                  : "ETW 提权采集"}
            </span>
          )}
          <button
            type="button"
            onClick={onOpenProxySettings}
            style={{
              background: "transparent",
              border: "none",
              padding: 0,
              cursor: "pointer",
              fontSize: 12.5,
              color: proxyStatus.connected ? "var(--flow-direct)" : "var(--text-muted)",
              transition: "color 150ms ease",
            }}
            title="点击配置 Clash Verge / Mihomo 控制面地址"
          >
            {proxyStatus.connected ? "Clash Verge 已联动" : "代理未连接"}
          </button>
        </div>

        <button
          type="button"
          className="fl-btn"
          style={{ width: 32, padding: 0 }}
          onClick={onToggleTheme}
          title={theme === "dark" ? "切换至精工浅色主题" : "切换至深岩墨主题"}
          aria-label="切换深浅主题"
        >
          {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
        </button>
      </div>
    </header>
  );
}
