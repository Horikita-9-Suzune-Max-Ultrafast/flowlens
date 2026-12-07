import {
  AlertTriangle,
  AppWindow,
  Cloud,
  Code2,
  Cpu,
  Gamepad2,
  Globe,
  Layers,
  MessageSquare,
  Music,
  Network,
  Shield,
  Sparkles,
  Terminal,
} from "lucide-react";

interface Props {
  iconKey?: string | null;
  size?: number;
}

export function AppIcon({ iconKey, size = 15 }: Props) {
  const props = { size, strokeWidth: 1.75, style: { flexShrink: 0 } };
  switch (iconKey) {
    case "chrome":
    case "edge":
    case "firefox":
      return <Globe {...props} />;
    case "steam":
      return <Gamepad2 {...props} />;
    case "wechat":
    case "chat":
      return <MessageSquare {...props} />;
    case "music":
      return <Music {...props} />;
    case "nvidia":
      return <Cpu {...props} />;
    case "ai":
      return <Sparkles {...props} />;
    case "proxy":
      return <Network {...props} />;
    case "code":
    case "node":
      return <Code2 {...props} />;
    case "windows":
      return <AppWindow {...props} />;
    case "shield":
      return <Shield {...props} />;
    case "cloud":
      return <Cloud {...props} />;
    case "alert":
      return <AlertTriangle {...props} style={{ ...props.style, color: "var(--flow-reject)" }} />;
    case "other":
      return <Layers {...props} />;
    default:
      return <Terminal {...props} />;
  }
}
