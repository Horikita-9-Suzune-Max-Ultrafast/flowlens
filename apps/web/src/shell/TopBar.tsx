import { ArrowDown, ArrowUp, Moon, Settings, ShieldCheck, Sun } from "lucide-react";
import { useState, type MouseEvent } from "react";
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
  isTauriDesktop: boolean;
  isMaximized: boolean;
  onToggleTheme: () => void;
  onSwitchMode: (mode: "live" | "replay") => void;
  onRequestElevate: () => void;
  onOpenProxySettings: () => void;
  onOpenSettings: () => void;
  onWindowMinimize: () => void;
  onWindowToggleMaximize: () => void;
  onWindowClose: () => void;
  onWindowStartDragging: () => void;
}

const INTERACTIVE_SELECTOR =
  "button, a, input, select, textarea, [role='tablist'], [data-no-drag='true']";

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
  isTauriDesktop,
  isMaximized,
  onToggleTheme,
  onSwitchMode,
  onRequestElevate,
  onOpenProxySettings,
  onOpenSettings,
  onWindowMinimize,
  onWindowToggleMaximize,
  onWindowClose,
  onWindowStartDragging,
}: TopBarProps) {
  const isReplay = mode === "replayMock";
  const [iconLoadFailed, setIconLoadFailed] = useState(false);

  const dailyLabel = isReplay ? "会话累计" : "今日已记录";
  const dailyTooltip = isReplay
    ? `下行 ${formatBytes(totalRxBytes)} / 上行 ${formatBytes(totalTxBytes)}`
    : `下行 ${formatBytes(totalRxBytes)} / 上行 ${formatBytes(totalTxBytes)}，已运行记录 ${formatRecordingDuration(todayRecordedSecs)}（仅计运行与后台驻留期）`;

  const handleHeaderMouseDown = (e: MouseEvent<HTMLElement>) => {
    if (!isTauriDesktop || e.button !== 0 || e.detail > 1) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest(INTERACTIVE_SELECTOR)) return;
    onWindowStartDragging();
  };

  const handleHeaderDoubleClick = (e: MouseEvent<HTMLElement>) => {
    if (!isTauriDesktop) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest(INTERACTIVE_SELECTOR)) return;
    onWindowToggleMaximize();
  };

  return (
    <header
      className="fl-top"
      data-desktop={isTauriDesktop ? "true" : undefined}
      data-tauri-drag-region={isTauriDesktop ? "" : undefined}
      onMouseDown={handleHeaderMouseDown}
      onDoubleClick={handleHeaderDoubleClick}
    >
      <div
        data-tauri-drag-region={isTauriDesktop ? "" : undefined}
        style={{ display: "flex", alignItems: "center", gap: 14, minWidth: 0 }}
      >
        <div
          data-tauri-drag-region={isTauriDesktop ? "" : undefined}
          style={{ display: "flex", alignItems: "center", gap: 9, flexShrink: 0 }}
        >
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
          gap: 14,
          fontSize: 13,
          fontWeight: 600,
          flexShrink: 0,
        }}
      >
        <span style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "var(--flow-rx-base)" }}>
          <ArrowDown size={13.5} strokeWidth={2.2} />
          {formatRate(globalRxBps, rateUnit)}
        </span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "var(--flow-tx-base)" }}>
          <ArrowUp size={13.5} strokeWidth={2.2} />
          {formatRate(globalTxBps, rateUnit)}
        </span>
        <span className="fl-top-sep hidden md:inline-block" aria-hidden="true" />
        <span
          className="hidden md:inline"
          style={{ color: "var(--text-primary)", fontWeight: 500, fontSize: 12.5 }}
          title={dailyTooltip}
        >
          <span style={{ color: "var(--text-muted)", marginRight: 5 }}>{dailyLabel}</span>
          {formatBytes(totalRxBytes + totalTxBytes)}
        </span>
        <span className="fl-top-sep hidden xl:inline-block" aria-hidden="true" />
        <span
          className="hidden xl:inline"
          style={{ color: "var(--text-secondary)", fontWeight: 500, fontSize: 12.5 }}
        >
          <span style={{ color: "var(--text-muted)", marginRight: 5 }}>活跃连接</span>
          {activeConnections}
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
            width: 30,
            height: 30,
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
          style={{ width: 30, height: 30, padding: 0 }}
          onClick={onToggleTheme}
          title={theme === "dark" ? "切换至精工浅白主题" : "切换至深岩墨主题"}
          aria-label="切换深浅主题"
        >
          {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
        </button>

        {isTauriDesktop && (
          <div className="fl-win-controls" role="group" aria-label="窗口控制" data-no-drag="true">
            <button
              type="button"
              className="fl-win-btn"
              onClick={onWindowMinimize}
              title="最小化"
              aria-label="最小化窗口"
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                <path d="M1 5.5H9" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" />
              </svg>
            </button>
            <button
              type="button"
              className="fl-win-btn"
              onClick={onWindowToggleMaximize}
              title={isMaximized ? "向下还原" : "最大化"}
              aria-label={isMaximized ? "向下还原窗口" : "最大化窗口"}
            >
              {isMaximized ? (
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                  <path
                    d="M3.2 3.2V1.8C3.2 1.47 3.47 1.2 3.8 1.2H8.2C8.53 1.2 8.8 1.47 8.8 1.8V6.2C8.8 6.53 8.53 6.8 8.2 6.8H6.8"
                    stroke="currentColor"
                    strokeWidth="1.05"
                  />
                  <rect
                    x="1.2"
                    y="3.2"
                    width="5.6"
                    height="5.6"
                    rx="0.9"
                    stroke="currentColor"
                    strokeWidth="1.05"
                  />
                </svg>
              ) : (
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                  <rect
                    x="1.35"
                    y="1.35"
                    width="7.3"
                    height="7.3"
                    rx="1.1"
                    stroke="currentColor"
                    strokeWidth="1.1"
                  />
                </svg>
              )}
            </button>
            <button
              type="button"
              className="fl-win-btn fl-win-btn-close"
              onClick={onWindowClose}
              title="关闭窗口"
              aria-label="关闭窗口"
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                <path
                  d="M1.8 1.8L8.2 8.2M8.2 1.8L1.8 8.2"
                  stroke="currentColor"
                  strokeWidth="1.18"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
