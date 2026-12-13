// Colored flat-vector brand marks for supported mainstream MCP AI clients.
import type { JSX } from "react";

interface BrandLogoProps {
  clientId: string;
  className?: string;
}

function renderBrandSvg(clientId: string): JSX.Element {
  switch (clientId) {
    case "claude_code":
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <rect x="2" y="2" width="20" height="20" rx="5.5" fill="#D97757" />
          <path
            d="m7.2 9.2 3.1 2.8-3.1 2.8"
            stroke="#FFF7ED"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M12.3 14.8h4.5"
            stroke="#FFF7ED"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      );
    case "claude_desktop":
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <circle cx="12" cy="12" r="2.2" fill="#D97757" />
          <path
            d="M12 2.5v5.1M12 16.4v5.1M2.5 12h5.1M16.4 12h5.1M5.3 5.3l3.6 3.6M15.1 15.1l3.6 3.6M18.7 5.3l-3.6 3.6M8.9 15.1l-3.6 3.6"
            stroke="#E08262"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
        </svg>
      );
    case "cursor":
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <path d="M12 2 20.5 7v10L12 22 3.5 17V7L12 2Z" fill="#2A2A34" />
          <path d="M12 2 20.5 7 12 12 3.5 7 12 2Z" fill="#E4E4EE" />
          <path d="M20.5 7v10L12 22V12l8.5-5Z" fill="#7A7A8C" />
          <path d="M12 12v10L3.5 17V7L12 12Z" fill="#A1A1B5" />
          <path d="m10.5 7.4 6.2 3.8-4.7 1.3-1.5 4.4V7.4Z" fill="#111116" />
        </svg>
      );
    case "codex":
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <rect x="2" y="2" width="20" height="20" rx="5.5" fill="#10A37F" />
          <circle cx="12" cy="12" r="5.5" stroke="#ECFEFF" strokeWidth="1.8" strokeDasharray="7 3" />
          <circle cx="12" cy="12" r="2.1" fill="#ECFEFF" />
        </svg>
      );
    case "windsurf":
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <path
            d="M4 17.2C6.8 11.4 10.6 7.4 16.8 5.2L19.8 6.4C14.7 9 11.7 12.6 9.8 18.2L4 17.2Z"
            fill="#09B6A2"
          />
          <path
            d="M8.5 18.6C10.9 13.7 14.3 10.5 19.6 8.6L21 9.8C16.7 12 14.2 14.8 12.6 19.4L8.5 18.6Z"
            fill="#38BDF8"
          />
        </svg>
      );
    case "vscode":
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <path d="M16.8 2.4 21 4.4v15.2l-4.2 2V2.4Z" fill="#1F9CF0" />
          <path d="M16.8 2.4 7.3 11.2 4.2 8.9 2.6 10l3.1 2-3.1 2 1.6 1.1 3.1-2.3 9.5 8.8V2.4Z" fill="#007ACC" />
          <path d="m16.8 17.1-7-5.1 7-5.1v10.2Z" fill="#0B5CAD" />
        </svg>
      );
    case "antigravity":
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <path d="M12 2.5 20.5 19.5h-4.3l-4.2-8.8-4.2 8.8H3.5L12 2.5Z" fill="#818CF8" />
          <path d="M12 10.7 16.2 19.5h-8.4L12 10.7Z" fill="#38BDF8" fillOpacity="0.4" />
          <circle cx="12" cy="7.3" r="1.4" fill="#E0E7FF" />
        </svg>
      );
    case "gemini_cli":
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <path d="M12 2c1.2 5.6 4.4 8.8 10 10-5.6 1.2-8.8 4.4-10 10V2Z" fill="#60A5FA" />
          <path d="M12 2C10.8 7.6 7.6 10.8 2 12c5.6 1.2 8.8 4.4 10 10V2Z" fill="#A78BFA" />
        </svg>
      );
    case "zed":
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <rect x="2.5" y="2.5" width="19" height="19" rx="4.5" fill="#0A3A96" stroke="#3B82F6" strokeWidth="1.2" />
          <path
            d="M7 7.5h10l-9.2 9H17"
            stroke="#93C5FD"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "trae":
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="#0F2D23" stroke="#10B981" strokeWidth="1.2" />
          <path
            d="M7 8h10M12 8v8.8"
            stroke="#34D399"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        </svg>
      );
    case "opencode":
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <rect x="2.5" y="2.5" width="19" height="19" rx="4.5" fill="#1C1C24" stroke="#525263" strokeWidth="1.2" />
          <rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="#F4F4F5" />
          <rect x="9.5" y="9.5" width="5" height="5" rx="0.8" fill="#FB7185" />
        </svg>
      );
    case "kiro":
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <path
            d="M12 2.8c-4.4 0-7.6 3.3-7.6 7.8V19c0 .9 1 1.4 1.8.9l2-1.4 1.9 1.4c.5.4 1.3.4 1.8 0l2.1-1.4 2 1.4c.8.5 1.8 0 1.8-.9v-8.4C19.6 6.1 16.4 2.8 12 2.8Z"
            fill="#8B5CF6"
          />
          <circle cx="9.8" cy="10.4" r="1.2" fill="#FAF9F5" />
          <circle cx="14.2" cy="10.4" r="1.2" fill="#FAF9F5" />
        </svg>
      );
    case "cherry_studio":
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <path d="M12.8 4.2c1.2 2.6.8 5.2-3.4 7.6" stroke="#34D399" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M12.8 4.2c1.1 2.7 2.2 5.4 2.8 7.8" stroke="#34D399" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M12.8 4.2c2.2-.8 4.4-.2 5.2 1.4-2.1.8-4.1.2-5.2-1.4Z" fill="#34D399" />
          <circle cx="8.4" cy="15.8" r="4.1" fill="#F43F5E" />
          <circle cx="15.8" cy="15.6" r="3.9" fill="#FB7185" />
        </svg>
      );
    case "goose":
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="#1D1D24" stroke="#F59E0B" strokeWidth="1.2" />
          <path d="M8 15.8c0-3.7 2.1-7.4 5.8-8.3l3.6 2-3.2 1.8c.2 1.8-.3 3.7-1.6 5.2H8V15.8Z" fill="#FBBF24" />
          <circle cx="12.5" cy="9.9" r="0.9" fill="#18181B" />
        </svg>
      );
    case "dsh":
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <rect x="2.5" y="3" width="19" height="18" rx="4.5" fill="#0E2630" stroke="#06B6D4" strokeWidth="1.2" />
          <path
            d="m7.2 9.4 3.1 2.6-3.1 2.6M12.4 14.6h4.2"
            stroke="#22D3EE"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "pi":
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="#232042" stroke="#818CF8" strokeWidth="1.2" />
          <path
            d="M7 8.4h10M9.8 8.4v7.6M14.4 8.4v5.8c0 1.1.7 1.8 1.6 1.8"
            stroke="#FBBF24"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      );
    case "prompt":
    default:
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="#18181F" stroke="#525263" strokeWidth="1.2" />
          <path
            d="M8.5 9.5h7M8.5 13h4.5M8 16.5l1.8-1.5"
            stroke="#D4D4DF"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
        </svg>
      );
  }
}

/** Renders the colored brand logo badge for an external AI tool without CSS gradients or runtime HTML injection. */
export function AgentBrandLogo({ clientId, className }: BrandLogoProps): JSX.Element {
  return (
    <span
      data-slot="brand-logo"
      data-agent-brand-logo={clientId}
      aria-hidden="true"
      className={className}
    >
      {renderBrandSvg(clientId)}
    </span>
  );
}
