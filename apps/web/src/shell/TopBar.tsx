import { ArrowDown, ArrowUp, Moon, Settings, ShieldCheck, Sun } from "lucide-react";
import { useState } from "react";
import type {
  ActiveLens,
  CollectorMode,
  ProxyAdapterStatus,
  RateUnit,
  ResolvedTheme,
} from "../types/flowlens";
import { formatBytes, formatRate, formatRecordingDuration } from "../utils/format";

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
  todayRecordedSecs: number;
  activeConnections: number;
  theme: ResolvedTheme;
  rateUnit: RateUnit;
  activeLens: ActiveLens;
  onToggleTheme: () => void;
  onSwitchMode: (mode: "live" | "replay") => void;
  onRequestElevate: () => void;
  onOpenProxySettings: () => void;
  onOpenSettings: () => void;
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
  todayRecordedSecs,
  activeConnections,
  theme,
  rateUnit,
  activeLens,
  onToggleTheme,
  onSwitchMode,
  onRequestElevate,
  onOpenProxySettings,
  onOpenSettings,
}: TopBarProps) {
  const isReplay = mode === "replayMock";
  const [iconLoadFailed, setIconLoadFailed] = useState(false);

  const dailyLabel = isReplay ? "会话累计" : "今日已记录";
  const dailyTooltip = isReplay
    ? `下行 ${formatBytes(totalRxBytes)} / 上行 ${formatBytes(totalTxBytes)}`
    : `下行 ${formatBytes(totalRxBytes)} / 上行 ${formatBytes(totalTxBytes)}，已运行记录 ${formatRecordingDuration(todayRecordedSecs)}（仅计运行与后台驻留期）`;

  return (
    <header className="fl-top">
      <div style={{ display: "flex", alignItems: "center", gap: 14, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 9, flexShrink: 0 }}>
          {!iconLoadFailed ? (
            <img
              src="/favicon.png"
              alt=""
              width={24}
              height={24}
              onError={() => setIconLoadFailed(true)}
              style={{
                width: 24,
                height: 24,
                borderRadius: 6,
                objectFit: "contain",
                display: "block",
                flexShrink: 0,
              }}
            />
          ) : (
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <rect
                x="2"
                y="2"
                width="20"
                height="20"
                rx="6"
                stroke="var(--border-strong)"
                strokeWidth="1.25"
                fill="var(--bg-elevated)"
              />
              <circle
                cx="12"
                cy="12"
                r="6.2"
                stroke="var(--border-strong)"
                strokeWidth="1.1"
                fill="var(--bg-surface)"
              />
              <path
                d="M6.2 9.4C9.8 9.4 11.4 14.6 17.8 14.6"
                stroke="var(--flow-rx-base)"
                strokeWidth="2.1"
                strokeLinecap="round"
              />
              <path
                d="M6.2 14.6C10.2 14.6 11.8 9.4 17.8 9.4"
                stroke="var(--flow-tx-base)"
                strokeWidth="1.75"
                strokeLinecap="round"
              />
            </svg>
          )}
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
          {formatRate(globalRxBps, rateUnit)}
        </span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "var(--flow-tx-base)" }}>
          <ArrowUp size={14} strokeWidth={2.2} />
          {formatRate(globalTxBps, rateUnit)}
        </span>
        <span
          className="hidden md:inline"
          style={{ color: "var(--text-primary)", fontWeight: 500, fontSize: 13 }}
          title={dailyTooltip}
        >
          {dailyLabel} {formatBytes(totalRxBytes + totalTxBytes)}
        </span>
        <span
          className="hidden xl:inline"
          style={{ color: "var(--text-secondary)", fontWeight: 500, fontSize: 13 }}
        >
          活跃连接 {activeConnections}
        </span>
      </div>

      {/* Right utility group */}
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
        <div
          className="hidden lg:flex"
          style={{ alignItems: "center", gap: 14, fontSize: 12.5, color: "var(--text-secondary)", marginRight: 4 }}
        >
          {!isReplay && !isElevated ? (
            <button
              type="button"
              className="fl-btn"
              style={{
                height: 26,
                fontSize: 12,
                borderColor: "var(--flow-rx-base)",
                color: "var(--flow-rx-base)",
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
          style={{
            width: 32,
            padding: 0,
            borderColor: activeLens === "settings" ? "var(--flow-rx-base)" : undefined,
            color: activeLens === "settings" ? "var(--flow-rx-base)" : undefined,
            background: activeLens === "settings" ? "var(--accent-rx-soft)" : undefined,
          }}
          onClick={onOpenSettings}
          title="打开设置中心 (快捷键 7)"
          aria-label="打开设置中心"
        >
          <Settings size={15} />
        </button>

        <button
          type="button"
          className="fl-btn"
          style={{ width: 32, padding: 0 }}
          onClick={onToggleTheme}
          title={theme === "dark" ? "切换至精工浅白主题" : "切换至深岩墨主题"}
          aria-label="切换深浅主题"
        >
          {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
        </button>
      </div>
    </header>
  );
}
