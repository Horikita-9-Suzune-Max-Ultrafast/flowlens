import { RotateCcw, Save } from "lucide-react";
import { useEffect, useState } from "react";
import {
  fetchFirewallRules,
  fetchRules,
  unblockRule,
  updateProxyConfig,
} from "../api/client";
import type { FirewallRuleItem, ProxyAdapterStatus, SemanticRuleInfo } from "../types/flowlens";
import { categoryLabel, formatClock } from "../utils/format";

interface RulesAndGuardLensProps {
  proxyStatus: ProxyAdapterStatus;
  firewallRefreshNonce: number;
}

export function RulesAndGuardLens({
  proxyStatus,
  firewallRefreshNonce,
}: RulesAndGuardLensProps) {
  const [proxyEndpoint, setProxyEndpoint] = useState(
    proxyStatus.endpoint === "auto" ? "http://127.0.0.1:9097" : proxyStatus.endpoint
  );
  const [proxySecret, setProxySecret] = useState("");
  const [proxySavedMsg, setProxySavedMsg] = useState<string | null>(null);

  const [fwRules, setFwRules] = useState<FirewallRuleItem[]>([]);
  const [semRules, setSemRules] = useState<SemanticRuleInfo[]>([]);
  const [ruleSearch, setRuleSearch] = useState("");

  const reloadFirewall = () => {
    fetchFirewallRules().then(setFwRules).catch(() => {});
  };

  useEffect(() => {
    fetchRules().then(setSemRules).catch(() => {});
    reloadFirewall();
  }, [firewallRefreshNonce]);

  const handleSaveProxy = async (e: React.FormEvent) => {
    e.preventDefault();
    setProxySavedMsg(null);
    try {
      await updateProxyConfig(proxyEndpoint, proxySecret);
      setProxySavedMsg("已更新代理控制面配置，后台适配器将在 2 秒内自动重连。");
    } catch {
      setProxySavedMsg("保存失败，请确认 FlowLens 本地服务正在运行。");
    }
  };

  const handleUnblock = async (ruleName: string) => {
    try {
      await unblockRule(ruleName);
      reloadFirewall();
    } catch {
      // ignore
    }
  };

  const visibleSemRules = semRules.filter((r) => {
    if (!ruleSearch.trim()) return true;
    const q = ruleSearch.toLowerCase();
    return (
      r.serviceName.toLowerCase().includes(q) ||
      r.description.toLowerCase().includes(q) ||
      r.domainPatterns.some((d) => d.toLowerCase().includes(q)) ||
      r.processPatterns.some((p) => p.toLowerCase().includes(q))
    );
  });

  return (
    <section
      aria-label="规则与防护管理台"
      className="fl-view-enter"
      style={{
        flex: 1,
        minHeight: 0,
        overflowY: "auto",
        padding: "14px 16px",
        display: "flex",
        flexDirection: "column",
        gap: 14,
      }}
    >
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
          gap: 14,
        }}
      >
        {/* Proxy Controller Adapter Settings */}
        <form
          onSubmit={handleSaveProxy}
          className="surface-panel"
          style={{
            borderRadius: "var(--radius-outer)",
            padding: 16,
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
            <h2 style={{ margin: 0, fontSize: 14.5, fontWeight: 600 }}>
              代理控制面联动（Clash Verge / Mihomo / Sing-box）
            </h2>
            <span
              style={{
                fontSize: 12,
                color: proxyStatus.connected ? "var(--flow-direct)" : "var(--text-muted)",
                fontWeight: 600,
              }}
            >
              {proxyStatus.connected ? "已连接" : "未连接"}
            </span>
          </div>
          <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
            同时订阅 <span className="mono">WS /logs</span> 与 <span className="mono">/connections</span>，实时捕获秒拒 REJECT 规则、代理节点链与精准字节数。
          </div>

          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5 }}>
            <span style={{ color: "var(--text-secondary)" }}>External Controller 地址</span>
            <input
              type="text"
              value={proxyEndpoint}
              onChange={(e) => setProxyEndpoint(e.target.value)}
              placeholder="http://127.0.0.1:9097"
              className="mono"
              style={{
                height: 32,
                padding: "0 10px",
                borderRadius: "var(--radius-control)",
                border: "1px solid var(--border-subtle)",
                background: "var(--bg-input)",
                color: "var(--text-primary)",
                fontSize: 12.5,
              }}
            />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5 }}>
            <span style={{ color: "var(--text-secondary)" }}>访问密钥 Secret（未设置可留空）</span>
            <input
              type="password"
              value={proxySecret}
              onChange={(e) => setProxySecret(e.target.value)}
              placeholder="可选 Bearer Secret"
              className="mono"
              style={{
                height: 32,
                padding: "0 10px",
                borderRadius: "var(--radius-control)",
                border: "1px solid var(--border-subtle)",
                background: "var(--bg-input)",
                color: "var(--text-primary)",
                fontSize: 12.5,
              }}
            />
          </label>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
            <button type="submit" className="fl-btn fl-btn-primary">
              <Save size={14} />
              保存并重连
            </button>
            {proxySavedMsg && (
              <span style={{ fontSize: 12, color: "var(--flow-rx-base)" }}>{proxySavedMsg}</span>
            )}
          </div>
        </form>

        {/* Reversible Firewall Rules List */}
        <div
          className="surface-panel"
          style={{
            borderRadius: "var(--radius-outer)",
            padding: 16,
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
            <h2 style={{ margin: 0, fontSize: 14.5, fontWeight: 600 }}>
              可逆出站阻断规则（FlowLens-Block-*）
            </h2>
            <span className="tabular" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
              共 {fwRules.length} 条
            </span>
          </div>
          <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
            所有规则均独立命名并受关键系统进程护栏保护，随时可一键撤销恢复网络。
          </div>

          {fwRules.length === 0 ? (
            <div
              style={{
                padding: 18,
                borderRadius: "var(--radius-inner)",
                background: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-muted)",
                fontSize: 12.5,
              }}
            >
              当前未创建任何出站阻断规则。点击任意流量条目可在右侧详情抽屉中按需阻断。
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {fwRules.map((r) => (
                <div
                  key={r.ruleName}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    padding: "9px 11px",
                    borderRadius: "var(--radius-inner)",
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div className="mono" style={{ fontSize: 12.5, fontWeight: 600 }}>
                      {r.processName}
                    </div>
                    <div className="mono" style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                      {r.ruleName} {formatClock(r.createdAtMs)}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="fl-btn"
                    onClick={() => handleUnblock(r.ruleName)}
                  >
                    <RotateCcw size={13} />
                    恢复放行
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Offline Semantic Fingerprint Dictionary */}
      <div
        className="surface-panel"
        style={{
          borderRadius: "var(--radius-outer)",
          padding: 16,
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div>
            <h2 style={{ margin: 0, fontSize: 14.5, fontWeight: 600 }}>
              离线人话语义规则词典（{semRules.length} 组内置规则）
            </h2>
            <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 2 }}>
              位于 rules/builtin/*.json，100% 本地毫秒匹配，支持随时扩展自定义规则包
            </div>
          </div>
          <input
            type="text"
            value={ruleSearch}
            onChange={(e) => setRuleSearch(e.target.value)}
            placeholder="搜索服务名、域名或进程..."
            style={{
              height: 30,
              width: 240,
              maxWidth: "100%",
              padding: "0 10px",
              borderRadius: "var(--radius-control)",
              border: "1px solid var(--border-subtle)",
              background: "var(--bg-input)",
              color: "var(--text-primary)",
              fontSize: 12.5,
            }}
          />
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
            gap: 10,
          }}
        >
          {visibleSemRules.map((rule) => (
            <div
              key={rule.id}
              style={{
                padding: "10px 12px",
                borderRadius: "var(--radius-inner)",
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                display: "flex",
                flexDirection: "column",
                gap: 4,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <strong style={{ fontSize: 13 }}>{rule.serviceName}</strong>
                <span style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                  {categoryLabel(rule.category)}
                </span>
              </div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                {rule.description}
              </div>
              <div
                className="mono"
                style={{
                  fontSize: 11.5,
                  color: "var(--text-muted)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  marginTop: 2,
                }}
              >
                {rule.domainPatterns.slice(0, 3).join(", ")}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
