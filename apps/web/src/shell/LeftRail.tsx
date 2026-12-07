import { Activity, BarChart3, GitFork, Globe2, ScrollText, ShieldCheck } from "lucide-react";
import type { ActiveLens } from "../types/flowlens";

interface LeftRailProps {
  activeLens: ActiveLens;
  anomalyCount: number;
  onSelectLens: (lens: ActiveLens) => void;
}

const NAV_ITEMS: { id: ActiveLens; label: string; icon: typeof GitFork }[] = [
  { id: "ranking", label: "应用排行", icon: BarChart3 },
  { id: "sankey", label: "流向河", icon: GitFork },
  { id: "logs", label: "日志中心", icon: ScrollText },
  { id: "swimlanes", label: "时空泳道", icon: Activity },
  { id: "globe", label: "全球航线", icon: Globe2 },
  { id: "rules", label: "规则防护", icon: ShieldCheck },
];

export function LeftRail({ activeLens, anomalyCount, onSelectLens }: LeftRailProps) {
  return (
    <nav className="fl-rail" aria-label="主视图切换">
      <div
        style={{
          display: "flex",
          flexDirection: "inherit",
          alignItems: "center",
          gap: 6,
          width: "100%",
          justifyContent: "center",
        }}
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeLens === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectLens(item.id)}
              title={item.label}
              aria-label={item.label}
              aria-current={active ? "page" : undefined}
              style={{
                position: "relative",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 3,
                width: 50,
                height: 46,
                borderRadius: "var(--radius-inner)",
                border: active ? "1px solid var(--border-strong)" : "1px solid transparent",
                background: active ? "var(--bg-active)" : "transparent",
                color: active ? "var(--text-primary)" : "var(--text-muted)",
                boxShadow: active ? "var(--specular-top)" : "none",
                cursor: "pointer",
                transition:
                  "background-color 150ms ease, color 150ms ease, border-color 150ms ease, transform 140ms var(--ease-out)",
              }}
            >
              <Icon size={17} strokeWidth={active ? 2 : 1.65} />
              <span style={{ fontSize: 11, fontWeight: active ? 600 : 500, lineHeight: 1 }}>
                {item.label}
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
    </nav>
  );
}
