import {
  Activity,
  BarChart3,
  GitFork,
  Globe2,
  ScrollText,
  Settings,
  ShieldCheck,
} from "lucide-react";
import type { ActiveLens } from "../types/flowlens";

interface LeftRailProps {
  activeLens: ActiveLens;
  anomalyCount: number;
  onSelectLens: (lens: ActiveLens) => void;
}

const PRIMARY_ITEMS: { id: ActiveLens; label: string; shortLabel: string; shortcut: string; icon: typeof GitFork }[] = [
  { id: "ranking", label: "应用排行", shortLabel: "排行", shortcut: "1", icon: BarChart3 },
  { id: "sankey", label: "流向河", shortLabel: "流向", shortcut: "2", icon: GitFork },
  { id: "logs", label: "日志中心", shortLabel: "日志", shortcut: "3", icon: ScrollText },
  { id: "swimlanes", label: "时空泳道", shortLabel: "泳道", shortcut: "4", icon: Activity },
  { id: "globe", label: "全球航线", shortLabel: "航线", shortcut: "5", icon: Globe2 },
  { id: "rules", label: "规则防护", shortLabel: "规则", shortcut: "6", icon: ShieldCheck },
];

export function LeftRail({ activeLens, anomalyCount, onSelectLens }: LeftRailProps) {
  const settingsActive = activeLens === "settings";

  return (
    <nav className="fl-rail" aria-label="主视图切换">
      <div className="fl-rail-group">
        {PRIMARY_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeLens === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className="fl-rail-btn"
              data-active={active}
              onClick={() => onSelectLens(item.id)}
              title={`${item.label} (快捷键 ${item.shortcut})`}
              aria-label={item.label}
              aria-current={active ? "page" : undefined}
            >
              <Icon size={17} strokeWidth={active ? 2 : 1.65} />
              <span className="fl-rail-label-full" style={{ fontSize: 11, fontWeight: active ? 600 : 500, lineHeight: 1 }}>
                {item.label}
              </span>
              <span className="fl-rail-label-short" style={{ fontWeight: active ? 600 : 500 }}>
                {item.shortLabel}
              </span>
              {item.id === "logs" && anomalyCount > 0 && (
                <span
                  aria-hidden="true"
                  style={{
                    position: "absolute",
                    top: 6,
                    right: 8,
                    width: 6,
                    height: 6,
                    borderRadius: "50%",
                    background: "var(--flow-reject)",
                  }}
                />
              )}
            </button>
          );
        })}
      </div>

      <div className="fl-rail-bottom">
        <button
          type="button"
          className="fl-rail-btn"
          data-active={settingsActive}
          onClick={() => onSelectLens("settings")}
          title="设置 (快捷键 7)"
          aria-label="设置"
          aria-current={settingsActive ? "page" : undefined}
        >
          <Settings size={17} strokeWidth={settingsActive ? 2 : 1.65} />
          <span style={{ fontSize: 11, fontWeight: settingsActive ? 600 : 500, lineHeight: 1 }}>
            设置
          </span>
        </button>
      </div>
    </nav>
  );
}
