import {
  Activity,
  Cpu,
  Database,
  HardDrive,
  Keyboard,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  fetchRuntimeMetrics,
  resetTodayTotals,
  runLogMaintenance,
} from "../api/client";
import type {
  AppSettings,
  DesktopStatus,
  EcgSmoothing,
  MotionMode,
  RateUnit,
  RuntimeMetrics,
  ThemePreference,
} from "../types/flowlens";
import { formatBytes, formatRate, formatRecordingDuration } from "../utils/format";

interface SettingsLensProps {
  settings: AppSettings;
  desktopStatus: DesktopStatus;
  saving: boolean;
  saveFeedback: string | null;
  autoElevateBusy: boolean;
  autoElevateFeedback: string | null;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onToggleAutoElevateTask: (enabled: boolean) => Promise<void>;
  onTodayReset: () => void;
}

function SettingRow({
  title,
  description,
  control,
}: {
  title: string;
  description?: string;
  control: React.ReactNode;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 16,
        padding: "11px 0",
        borderBottom: "1px solid var(--border-subtle)",
        flexWrap: "wrap",
      }}
    >
      <div style={{ minWidth: 200, flex: 1 }}>
        <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--text-primary)" }}>
          {title}
        </div>
        {description && (
          <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 2, lineHeight: 1.45 }}>
            {description}
          </div>
        )}
      </div>
      <div style={{ flexShrink: 0 }}>{control}</div>
    </div>
  );
}

function ToggleSwitch({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className="fl-switch"
      onClick={() => onChange(!checked)}
    >
      <span className="fl-switch-thumb" />
    </button>
  );
}

export function SettingsLens({
  settings,
  desktopStatus,
  saving,
  saveFeedback,
  autoElevateBusy,
  autoElevateFeedback,
  onUpdateSettings,
  onToggleAutoElevateTask,
  onTodayReset,
}: SettingsLensProps) {
  const [metrics, setMetrics] = useState<RuntimeMetrics | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(false);

  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetMsg, setResetMsg] = useState<string | null>(null);

  const [maintaining, setMaintaining] = useState(false);
  const [maintMsg, setMaintMsg] = useState<string | null>(null);

  const loadMetrics = useCallback(async () => {
    setMetricsLoading(true);
    try {
      const m = await fetchRuntimeMetrics();
      setMetrics(m);
    } catch {
      // Ignore transient poll errors while reconnecting
    } finally {
      setMetricsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMetrics();
    const id = window.setInterval(() => {
      if (!document.hidden) {
        loadMetrics();
      }
    }, 3000);
    return () => window.clearInterval(id);
  }, [loadMetrics]);

  const handleConfirmReset = async () => {
    setResetting(true);
    setResetMsg(null);
    try {
      const res = await resetTodayTotals();
      onTodayReset();
      setConfirmReset(false);
      setResetMsg(res.message || "已清零今日流量账本与各应用累计值，历史日期数据保持完整。");
      await loadMetrics();
    } catch (err) {
      setResetMsg(err instanceof Error ? err.message : "重置今日流量失败");
    } finally {
      setResetting(false);
    }
  };

  const handleMaintenance = async () => {
    setMaintaining(true);
    setMaintMsg(null);
    try {
      const res = await runLogMaintenance();
      const afterMb = res.afterSizeMb ?? res.dbSizeMb;
      const pruned = res.prunedRows ?? 0;
      const summary =
        res.message ||
        `维护完成，已清理 ${pruned} 条过期记录${afterMb != null ? `，当前数据库 ${afterMb.toFixed(2)} MB` : ""}`;
      setMaintMsg(summary);
      await loadMetrics();
    } catch (err) {
      setMaintMsg(err instanceof Error ? err.message : "数据库压缩维护失败");
    } finally {
      setMaintaining(false);
    }
  };

  const totalTodayBytes = (metrics?.totalRxBytes ?? 0) + (metrics?.totalTxBytes ?? 0);

  return (
    <section
      aria-label="FlowLens 设置中心"
      className="fl-view-enter"
      style={{
        flex: 1,
        minHeight: 0,
        overflowY: "auto",
        padding: "14px 16px 24px",
        display: "flex",
        flexDirection: "column",
        gap: 14,
      }}
    >
      {/* Header Strip */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
          <SlidersHorizontal size={17} style={{ color: "var(--flow-rx-base)" }} />
          <h1 style={{ margin: 0, fontSize: 16, fontWeight: 700, letterSpacing: "-0.015em" }}>
            工作台设置与轻量驻留引擎
          </h1>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12 }}>
          {saving && <span style={{ color: "var(--text-secondary)" }}>正在同步配置...</span>}
          {!saving && saveFeedback && (
            <span style={{ color: "var(--flow-direct)", fontWeight: 500 }}>{saveFeedback}</span>
          )}
          <button
            type="button"
            className="fl-btn"
            style={{ height: 28, fontSize: 12 }}
            onClick={loadMetrics}
            disabled={metricsLoading}
          >
            <RefreshCw size={13} />
            刷新运行指标
          </button>
        </div>
      </div>

      {/* Live Lightweight Engine Telemetry Strip */}
      <div
        className="tabular"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(185px, 1fr))",
          gap: 10,
        }}
      >
        <div className="surface-panel" style={{ padding: "11px 14px", borderRadius: "var(--radius-inner)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-secondary)" }}>
            <Cpu size={13} style={{ color: "var(--flow-rx-base)" }} />
            后端采集内存 RSS
          </div>
          <div style={{ fontSize: 18, fontWeight: 700, marginTop: 3 }}>
            {metrics ? `${metrics.serverRssMb.toFixed(1)} MB` : "--"}
          </div>
          <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2 }}>
            零子进程 Win32 DNS 解析
          </div>
        </div>

        <div className="surface-panel" style={{ padding: "11px 14px", borderRadius: "var(--radius-inner)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-secondary)" }}>
            <Activity size={13} style={{ color: "var(--flow-direct)" }} />
            当前采集周期与模式
          </div>
          <div style={{ fontSize: 18, fontWeight: 700, marginTop: 3 }}>
            {metrics ? `${metrics.effectiveIntervalMs} ms` : "--"}
          </div>
          <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2 }}>
            {metrics
              ? metrics.isBackgroundMode
                ? "超轻后台静默态"
                : `前台实时态（${metrics.uiClients} 个界面订阅）`
              : "等待后端响应"}
          </div>
        </div>

        <div className="surface-panel" style={{ padding: "11px 14px", borderRadius: "var(--radius-inner)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-secondary)" }}>
            <Database size={13} style={{ color: "var(--flow-tx-base)" }} />
            SQLite 体积与日志行数
          </div>
          <div style={{ fontSize: 18, fontWeight: 700, marginTop: 3 }}>
            {metrics ? `${metrics.dbSizeMb.toFixed(2)} MB` : "--"}
          </div>
          <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2 }}>
            {metrics ? `当前存储 ${metrics.logRowCount.toLocaleString()} 条日志` : "本地 WAL 数据库"}
          </div>
        </div>

        <div className="surface-panel" style={{ padding: "11px 14px", borderRadius: "var(--radius-inner)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-secondary)" }}>
            <HardDrive size={13} style={{ color: "var(--flow-rx-shift)" }} />
            今日已记录时长与流量
          </div>
          <div style={{ fontSize: 18, fontWeight: 700, marginTop: 3 }}>
            {metrics ? formatRecordingDuration(metrics.todayRecordedSecs) : "--"}
          </div>
          <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2 }}>
            {metrics
              ? `已计 ${formatBytes(totalTodayBytes)}（↓ ${formatRate(metrics.globalRxBps, settings.rateUnit)}）`
              : "按本地日历 00:00 自动换日"}
          </div>
        </div>
      </div>

      {/* Main 2-Column Responsive Settings Grid */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))",
          gap: 14,
          alignItems: "start",
        }}
      >
        {/* Card 1: 外观与动效 */}
        <div
          className="surface-panel"
          style={{
            borderRadius: "var(--radius-outer)",
            padding: "14px 16px 6px",
          }}
        >
          <h2 style={{ margin: "0 0 6px", fontSize: 14.5, fontWeight: 700 }}>外观与动效</h2>

          <SettingRow
            title="界面主题"
            description="默认精工浅白光学仪器配色，可切换深岩墨或跟随系统外观"
            control={
              <div className="fl-segmented" role="radiogroup" aria-label="界面主题">
                {(
                  [
                    ["light", "精工浅白"],
                    ["dark", "深岩墨"],
                    ["system", "跟随系统"],
                  ] as [ThemePreference, string][]
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    className="fl-seg-item"
                    data-active={settings.theme === val}
                    onClick={() => onUpdateSettings({ theme: val })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            }
          />

          <SettingRow
            title="速率显示单位"
            description="在字节速率（KB/s, MB/s）与网络带宽比特率（Kbps, Mbps）间切换"
            control={
              <div className="fl-segmented" role="radiogroup" aria-label="速率显示单位">
                {(
                  [
                    ["bytes", "MB/s"],
                    ["bits", "Mbps"],
                  ] as [RateUnit, string][]
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    className="fl-seg-item"
                    data-active={settings.rateUnit === val}
                    onClick={() => onUpdateSettings({ rateUnit: val })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            }
          />

          <SettingRow
            title="动效风格"
            description="柔和渐入提供克制丝滑的视图过渡，极简静默彻底关闭动画节省电量"
            control={
              <div className="fl-segmented" role="radiogroup" aria-label="动效风格">
                {(
                  [
                    ["smooth", "柔和渐入"],
                    ["minimal", "极简静默"],
                  ] as [MotionMode, string][]
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    className="fl-seg-item"
                    data-active={settings.motionMode === val}
                    onClick={() => onUpdateSettings({ motionMode: val })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            }
          />

          <div style={{ padding: "11px 0 8px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
            <div style={{ minWidth: 200, flex: 1 }}>
              <div style={{ fontSize: 13.5, fontWeight: 600 }}>心电图平滑度</div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 2 }}>
                控制顶部带宽心电图与时空泳道波形的阻尼滤波强度
              </div>
            </div>
            <div className="fl-segmented" role="radiogroup" aria-label="心电图平滑度">
              {(
                [
                  ["balanced", "标准平滑"],
                  ["calm", "高阻尼平缓"],
                  ["raw", "原始瞬时"],
                ] as [EcgSmoothing, string][]
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  className="fl-seg-item"
                  data-active={settings.ecgSmoothing === val}
                  onClick={() => onUpdateSettings({ ecgSmoothing: val })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Card 2: 轻量与后台驻留 */}
        <div
          className="surface-panel"
          style={{
            borderRadius: "var(--radius-outer)",
            padding: "14px 16px 6px",
          }}
        >
          <h2 style={{ margin: "0 0 6px", fontSize: 14.5, fontWeight: 700 }}>轻量与后台驻留</h2>

          <SettingRow
            title="前台实时采样间隔"
            description="主窗口打开可见时的采集推送周期，1000ms 兼顾流畅度与低占用"
            control={
              <div className="fl-segmented" role="radiogroup" aria-label="前台实时采样间隔">
                {[500, 1000, 2000].map((ms) => (
                  <button
                    key={ms}
                    type="button"
                    className="fl-seg-item tabular"
                    data-active={settings.activeIntervalMs === ms}
                    onClick={() => onUpdateSettings({ activeIntervalMs: ms })}
                  >
                    {ms}ms
                  </button>
                ))}
              </div>
            }
          />

          <SettingRow
            title="后台静默采集间隔"
            description="隐藏到系统托盘且无界面订阅时自动降频，跳过桑基与 3D 构图"
            control={
              <div className="fl-segmented" role="radiogroup" aria-label="后台静默采集间隔">
                {[2000, 5000].map((ms) => (
                  <button
                    key={ms}
                    type="button"
                    className="fl-seg-item tabular"
                    data-active={settings.backgroundIntervalMs === ms}
                    onClick={() => onUpdateSettings({ backgroundIntervalMs: ms })}
                  >
                    {ms}ms
                  </button>
                ))}
              </div>
            }
          />

          <SettingRow
            title="关闭窗口行为"
            description="选择点击主窗口关闭按钮时的动作"
            control={
              <div className="fl-segmented" role="radiogroup" aria-label="关闭窗口行为">
                <button
                  type="button"
                  className="fl-seg-item"
                  data-active={settings.closeToTray}
                  onClick={() => onUpdateSettings({ closeToTray: true })}
                >
                  最小化到托盘
                </button>
                <button
                  type="button"
                  className="fl-seg-item"
                  data-active={!settings.closeToTray}
                  onClick={() => onUpdateSettings({ closeToTray: false })}
                >
                  彻底退出
                </button>
              </div>
            }
          />

          <SettingRow
            title="托盘极致省内存模式"
            description="隐藏到托盘时释放 WebView 界面进程，仅留纯 Rust 后台采集，点托盘瞬时恢复"
            control={
              <ToggleSwitch
                checked={settings.trayDestroyWebview}
                label="托盘极致省内存模式"
                onChange={(next) => onUpdateSettings({ trayDestroyWebview: next })}
              />
            }
          />

          <SettingRow
            title="开机静默启动到系统托盘"
            description={
              desktopStatus.isTauri
                ? "写入当前用户 HKCU 启动项（--minimized），开机自动无窗后台记录今日流量"
                : "当前为浏览器预览模式，开机静默启动需在 FlowLens 桌面客户端内启用"
            }
            control={
              <ToggleSwitch
                checked={settings.launchAtStartup}
                disabled={!desktopStatus.isTauri}
                label="开机静默启动到系统托盘"
                onChange={(next) => onUpdateSettings({ launchAtStartup: next })}
              />
            }
          />

          <div style={{ padding: "11px 0 8px", display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 13.5, fontWeight: 600 }}>免 UAC 自动提权（Windows 计划任务）</span>
                  {desktopStatus.isTauri && desktopStatus.autoElevateTask && !desktopStatus.autoElevateTaskPathMismatch && (
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        fontSize: 11,
                        fontWeight: 600,
                        padding: "1px 7px",
                        borderRadius: 999,
                        color: "var(--flow-direct)",
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <ShieldCheck size={11} />
                      已启用
                    </span>
                  )}
                  {desktopStatus.isTauri && desktopStatus.autoElevateTask && desktopStatus.autoElevateTaskPathMismatch && (
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        padding: "1px 7px",
                        borderRadius: 999,
                        color: "var(--flow-tx-base)",
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      路径需更新
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 2, lineHeight: 1.45 }}>
                  {!desktopStatus.isTauri
                    ? "当前为浏览器预览模式，免 UAC 自动提权需在 FlowLens 桌面客户端内启用"
                    : desktopStatus.autoElevateTask && desktopStatus.autoElevateTaskPathMismatch
                      ? "检测到 FlowLens 目录已移动，计划任务仍指向旧路径；点击「重新校准」同步当前目录后即可恢复零弹窗提权"
                      : desktopStatus.autoElevateTask
                        ? "已注册最高权限计划任务（FlowLensElevatedCollector），开机登录与日常打开均自动免弹窗启用原生 ETW 字节计量"
                        : "首次开启需确认 1 次 UAC 注册最高权限计划任务；此后登录系统与打开应用均自动免弹窗启用管理员 ETW 采集"}
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                {desktopStatus.isTauri && desktopStatus.autoElevateTask && desktopStatus.autoElevateTaskPathMismatch && (
                  <button
                    type="button"
                    className="fl-btn fl-btn-primary"
                    style={{ height: 28, fontSize: 12 }}
                    disabled={autoElevateBusy}
                    onClick={() => void onToggleAutoElevateTask(true)}
                  >
                    {autoElevateBusy ? "校准中..." : "重新校准"}
                  </button>
                )}
                <ToggleSwitch
                  checked={desktopStatus.autoElevateTask}
                  disabled={!desktopStatus.isTauri || autoElevateBusy}
                  label="免 UAC 自动提权（Windows 计划任务）"
                  onChange={(next) => void onToggleAutoElevateTask(next)}
                />
              </div>
            </div>
            {autoElevateFeedback && (
              <div style={{ fontSize: 12, color: "var(--flow-rx-base)", fontWeight: 500 }}>
                {autoElevateFeedback}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Card 3: 今日流量账本与存储维护 */}
      <div
        className="surface-panel"
        style={{
          borderRadius: "var(--radius-outer)",
          padding: "14px 16px 14px",
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        <h2 style={{ margin: 0, fontSize: 14.5, fontWeight: 700 }}>今日流量账本与存储维护</h2>

        <div
          style={{
            padding: "10px 12px",
            borderRadius: "var(--radius-inner)",
            background: "var(--bg-elevated)",
            border: "1px solid var(--border-subtle)",
            borderLeft: "3px solid var(--flow-rx-base)",
            fontSize: 12.5,
            color: "var(--text-primary)",
            lineHeight: 1.55,
          }}
        >
          今日累计流量仅统计 FlowLens 运行与后台驻留期间的真实字节增量，不包含启动前的系统历史流量，每日 00:00 自动换日归零。建议配合「开机静默启动到系统托盘」实现全天候低占用精准统计。
        </div>

        <SettingRow
          title="重置今日流量统计"
          description={
            metrics
              ? `当前账本日 ${metrics.todayDay}，已记录 ${formatRecordingDuration(metrics.todayRecordedSecs)}，累计 ${formatBytes(totalTodayBytes)}`
              : "立即清零今日总计与各应用今日累计字节数（保留历史日期数据）"
          }
          control={
            !confirmReset ? (
              <button
                type="button"
                className="fl-btn fl-btn-danger"
                onClick={() => setConfirmReset(true)}
              >
                <RotateCcw size={13} />
                重置今日流量统计
              </button>
            ) : (
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 12, color: "var(--flow-reject)", fontWeight: 600 }}>
                  确认清零今日统计？
                </span>
                <button
                  type="button"
                  className="fl-btn fl-btn-danger"
                  disabled={resetting}
                  onClick={handleConfirmReset}
                >
                  {resetting ? "正在清零..." : "确认清零"}
                </button>
                <button
                  type="button"
                  className="fl-btn"
                  onClick={() => setConfirmReset(false)}
                >
                  取消
                </button>
              </div>
            )
          }
        />

        {resetMsg && (
          <div style={{ fontSize: 12, color: "var(--flow-direct)", fontWeight: 500 }}>
            {resetMsg}
          </div>
        )}

        <SettingRow
          title="SQLite 历史日志保留天数"
          description="超期日志将在维护任务中自动清理，避免长期运行后磁盘无限增长"
          control={
            <div className="fl-segmented" role="radiogroup" aria-label="日志保留天数">
              {[3, 7, 14, 30].map((days) => (
                <button
                  key={days}
                  type="button"
                  className="fl-seg-item tabular"
                  data-active={settings.logRetentionDays === days}
                  onClick={() => onUpdateSettings({ logRetentionDays: days })}
                >
                  {days} 天
                </button>
              ))}
            </div>
          }
        />

        <SettingRow
          title="按天 JSONL 文本归档"
          description="默认关闭以降低每日磁盘写入；开启后同步写入 data/logs/flowlens-YYYY-MM-DD.jsonl"
          control={
            <ToggleSwitch
              checked={settings.jsonlArchiveEnabled}
              label="按天 JSONL 文本归档"
              onChange={(next) => onUpdateSettings({ jsonlArchiveEnabled: next })}
            />
          }
        />

        <div
          style={{
            paddingTop: 6,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 600 }}>清理过期并压缩数据库</div>
            <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 2 }}>
              清理超期及超上限日志行，并执行 SQLite WAL 截断与 VACUUM 释放磁盘空间
            </div>
          </div>
          <button
            type="button"
            className="fl-btn fl-btn-primary"
            disabled={maintaining}
            onClick={handleMaintenance}
          >
            <Trash2 size={13} />
            {maintaining ? "正在清理压缩..." : "清理过期并压缩数据库"}
          </button>
        </div>

        {maintMsg && (
          <div style={{ fontSize: 12, color: "var(--flow-rx-base)", fontWeight: 500 }}>
            {maintMsg}
          </div>
        )}
      </div>

      {/* Card 4: 快捷键速查 */}
      <div
        className="surface-panel"
        style={{
          borderRadius: "var(--radius-outer)",
          padding: "14px 16px",
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
          <Keyboard size={15} style={{ color: "var(--text-secondary)" }} />
          <h2 style={{ margin: 0, fontSize: 14.5, fontWeight: 700 }}>快捷键速查</h2>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
            gap: 10,
          }}
        >
          {[
            ["1 – 7", "依次切换 7 大工作台视图"],
            ["Esc", "关闭右侧流量解剖抽屉"],
            ["Space", "日志中心瞬时暂停或继续滚屏"],
          ].map(([keys, desc]) => (
            <div
              key={keys}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                padding: "8px 11px",
                borderRadius: "var(--radius-inner)",
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <span style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>{desc}</span>
              <kbd
                className="mono"
                style={{
                  padding: "2px 7px",
                  borderRadius: 5,
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-strong)",
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: "var(--text-primary)",
                  flexShrink: 0,
                }}
              >
                {keys}
              </kbd>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
