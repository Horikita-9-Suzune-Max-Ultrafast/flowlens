export type CollectorMode = "etwElevated" | "ipHelperFallback" | "replayMock";
export type Protocol = "TCP" | "UDP" | "QUIC" | "ICMP";
export type PolicyAction = "direct" | "proxy" | "reject" | "local";
export type RiskLevel = "normal" | "low" | "medium" | "high";
export type LogEventKind = "flowEvent" | "dnsQuery" | "proxyRoute" | "anomaly" | "action";
export type FlowStatus = "active" | "closed" | "rejected";
export type SankeyColumn = "app" | "channel" | "service" | "region";

export type ThemePreference = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";
export type RateUnit = "bytes" | "bits";
export type MotionMode = "smooth" | "minimal";
export type EcgSmoothing = "balanced" | "calm" | "raw";

export type SemanticCategory =
  | "webBrowsing"
  | "devAndAi"
  | "softwareUpdate"
  | "mediaStreaming"
  | "messagingSocial"
  | "cloudStorage"
  | "systemTelemetry"
  | "localNetwork"
  | "adsAndTrackers"
  | "unknownOutbound";

export interface ProcessIdentity {
  pid: number;
  name: string;
  displayName: string;
  exePath?: string | null;
  parentName?: string | null;
  svchostService?: string | null;
  signer?: string | null;
  signed: boolean;
  iconKey: string;
}

export interface GeoInfo {
  countryCode: string;
  countryName: string;
  city?: string | null;
  asn?: string | null;
  lat: number;
  lon: number;
}

export interface TrafficLogEntry {
  id: string;
  timestampMs: number;
  kind: LogEventKind;
  protocol: Protocol;
  status: FlowStatus;
  policyAction: PolicyAction;
  routeChannel: string;
  proxyNode?: string | null;
  matchedRule?: string | null;
  matchedRuleSummary?: string | null;
  process: ProcessIdentity;
  localAddr: string;
  localPort: number;
  remoteHost: string;
  remoteIp: string;
  remotePort: number;
  serviceName: string;
  category: SemanticCategory;
  humanSummary: string;
  rxBytes: number;
  txBytes: number;
  rxBps: number;
  txBps: number;
  durationMs: number;
  geo: GeoInfo;
  proxyGeo?: GeoInfo | null;
  riskLevel: RiskLevel;
  riskReasons: string[];
}

export interface SankeyNode {
  id: string;
  column: SankeyColumn;
  label: string;
  subtitle?: string | null;
  iconKey?: string | null;
  category?: SemanticCategory | null;
  policyAction?: PolicyAction | null;
  rxBps: number;
  txBps: number;
  totalBytes: number;
  activeFlows: number;
  riskLevel: RiskLevel;
  isOtherBucket: boolean;
  sampleFlowId?: string | null;
}

export interface SankeyLink {
  id: string;
  source: string;
  target: string;
  rxBps: number;
  txBps: number;
  totalBytes: number;
  policyAction: PolicyAction;
  riskLevel: RiskLevel;
  sampleFlowId?: string | null;
}

export interface SankeyGraph {
  nodes: SankeyNode[];
  links: SankeyLink[];
}

export interface TimelineBucket {
  timestampMs: number;
  rxBps: number;
  txBps: number;
  activeFlows: number;
  anomalyCount: number;
  rejectedCount: number;
  byCategory: Record<string, number>;
  byApp: Record<string, number>;
}

export interface GlobeArc {
  id: string;
  flowId: string;
  appName: string;
  targetHost: string;
  serviceName: string;
  policyAction: PolicyAction;
  proxyNode?: string | null;
  originLat: number;
  originLon: number;
  proxyLat?: number | null;
  proxyLon?: number | null;
  targetLat: number;
  targetLon: number;
  targetCountry: string;
  rxBps: number;
  txBps: number;
  riskLevel: RiskLevel;
}

export interface ProxyAdapterStatus {
  connected: boolean;
  provider: string;
  endpoint: string;
  activeProxiedFlows: number;
  lastError?: string | null;
}

export interface AppTrafficSummary {
  processName: string;
  displayName: string;
  iconKey: string;
  signer?: string | null;
  signed: boolean;
  svchostService?: string | null;
  rxBps: number;
  txBps: number;
  rxBytes: number;
  txBytes: number;
  activeFlows: number;
  proxyCount: number;
  directCount: number;
  rejectCount: number;
  highRisk: boolean;
}

export interface FlowSnapshotFrame {
  timestampMs: number;
  mode: CollectorMode;
  isElevated: boolean;
  proxyStatus: ProxyAdapterStatus;
  globalRxBps: number;
  globalTxBps: number;
  totalRxBytes: number;
  totalTxBytes: number;
  activeConnections: number;
  activeAnomalies: number;
  rejectedLastMin: number;
  appRankings: AppTrafficSummary[];
  sankey: SankeyGraph;
  timelinePoint: TimelineBucket;
  globeArcs: GlobeArc[];
  recentLogs: TrafficLogEntry[];
  todayRecordedSecs?: number;
  recordingSinceMs?: number;
  isBackgroundOptimized?: boolean;
}

export interface AppSettings {
  theme: ThemePreference;
  rateUnit: RateUnit;
  motionMode: MotionMode;
  ecgSmoothing: EcgSmoothing;
  activeIntervalMs: number;
  backgroundIntervalMs: number;
  closeToTray: boolean;
  trayDestroyWebview: boolean;
  launchAtStartup: boolean;
  logRetentionDays: number;
  jsonlArchiveEnabled: boolean;
}

export interface RuntimeMetrics {
  serverRssMb: number;
  uiClients: number;
  isBackgroundMode: boolean;
  effectiveIntervalMs: number;
  todayRecordedSecs: number;
  recordingSinceMs: number;
  todayDay: string;
  totalRxBytes: number;
  totalTxBytes: number;
  globalRxBps: number;
  globalTxBps: number;
  dbSizeMb: number;
  logRowCount: number;
}

export interface ResetTodayResponse {
  ok?: boolean;
  todayDay?: string;
  message?: string;
}

export interface MaintenanceResponse {
  ok?: boolean;
  prunedRows?: number;
  remainingRows?: number;
  beforeSizeMb?: number;
  afterSizeMb?: number;
  dbSizeMb?: number;
  message?: string;
}

export interface DesktopStatus {
  isTauri: boolean;
  launchAtStartup: boolean;
  closeToTray: boolean;
  trayDestroyWebview: boolean;
  autoElevateTask: boolean;
  autoElevateTaskPathMismatch: boolean;
}

export interface LogQueryResponse {
  total: number;
  items: TrafficLogEntry[];
  logDir: string;
}

export interface FirewallRuleItem {
  ruleName: string;
  processName: string;
  exePath: string;
  createdAtMs: number;
  reason: string;
}

export interface SemanticRuleInfo {
  id: string;
  serviceName: string;
  category: SemanticCategory;
  description: string;
  domainPatterns: string[];
  processPatterns: string[];
  isTracker: boolean;
}

export interface AiExplainResponse {
  flowId: string;
  mode: string;
  verdict: string;
  summary: string;
  details: string[];
  recommendation: string;
}

export type ActiveLens =
  | "ranking"
  | "sankey"
  | "logs"
  | "swimlanes"
  | "globe"
  | "rules"
  | "settings";
