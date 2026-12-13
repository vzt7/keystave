// Unified colored flat-vector brand marks synced from `@lobehub/icons-static-svg` + custom
// Keystave marks, shared by external MCP agents (Onboarding) and LLM model providers (Chat & Onboarding).
import { createElement, useId, type CSSProperties, type JSX, type ReactNode } from "react";
import type { ModelProviderBrandId } from "../settings/modelProviderBrand.ts";
import {
  BRAND_LOGO_SPECS,
  type BrandLogoId,
  type BrandLogoSpec,
  type BrandLogoSvgNode,
} from "./brandLogos.generated.ts";

const URL_REF_ATTRS = new Set(["fill", "stroke", "mask", "clipPath", "filter"]);

const AGENT_CLIENT_TO_BRAND_ID: Readonly<Record<string, BrandLogoId>> = {
  claude_code: "claude_code",
  claude_desktop: "anthropic",
  cursor: "cursor",
  codex: "codex",
  windsurf: "windsurf",
  vscode: "vscode",
  antigravity: "antigravity",
  gemini_cli: "gemini",
  zed: "zed",
  trae: "trae",
  opencode: "opencode",
  kiro: "kiro",
  dsh: "deepseek",
  pi: "pi",
  prompt: "prompt",
};

function scopeSvgAttrValue(key: string, value: string, uid: string): string {
  if (key === "id") {
    return `${uid}-${value}`;
  }
  if ((key === "href" || key === "xlinkHref") && value.startsWith("#")) {
    return `#${uid}-${value.slice(1)}`;
  }
  if (URL_REF_ATTRS.has(key) && value.includes("url(#")) {
    return value.replace(/url\(#([^)]+)\)/g, `url(#${uid}-$1)`);
  }
  return value;
}

function renderSvgAstNode(node: BrandLogoSvgNode, uid: string, key: number): ReactNode {
  const props: Record<string, unknown> = { key };
  if (node.attrs) {
    for (const [attrKey, attrVal] of Object.entries(node.attrs)) {
      props[attrKey] = scopeSvgAttrValue(attrKey, attrVal, uid);
    }
  }
  if (node.style) {
    props.style = node.style as CSSProperties;
  }
  const children = node.children?.map((child, idx) => renderSvgAstNode(child, uid, idx));
  return createElement(node.tag, props, ...(children ?? []));
}

function renderBrandSpec(spec: BrandLogoSpec, uid: string): JSX.Element {
  const svgProps: Record<string, unknown> = {
    viewBox: spec.viewBox,
    ...(spec.svgAttrs ?? { fill: "none" }),
  };
  if (spec.color) {
    svgProps.style = { color: spec.color } satisfies CSSProperties;
  }
  return createElement(
    "svg",
    svgProps,
    ...spec.children.map((child, idx) => renderSvgAstNode(child, uid, idx)),
  );
}

export interface BrandLogoProps {
  brandId: BrandLogoId;
  className?: string;
}

/** Low-level unified brand SVG renderer with instance-scoped SVG `<defs>` IDs (no HTML injection). */
export function BrandLogo({ brandId, className }: BrandLogoProps): JSX.Element {
  const uid = `ks-bl-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const spec = BRAND_LOGO_SPECS[brandId] ?? BRAND_LOGO_SPECS.prompt;
  return (
    <span data-slot="brand-logo" data-brand-logo={brandId} aria-hidden="true" className={className}>
      {renderBrandSpec(spec, uid)}
    </span>
  );
}

export interface AgentBrandLogoProps {
  clientId: string;
  className?: string;
}

/** Renders the official colored brand logo for an external MCP AI client (Onboarding). */
export function AgentBrandLogo({ clientId, className }: AgentBrandLogoProps): JSX.Element {
  const uid = `ks-al-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const brandId = AGENT_CLIENT_TO_BRAND_ID[clientId] ?? "prompt";
  const spec = BRAND_LOGO_SPECS[brandId];
  return (
    <span
      data-slot="brand-logo"
      data-agent-brand-logo={clientId}
      aria-hidden="true"
      className={className}
    >
      {renderBrandSpec(spec, uid)}
    </span>
  );
}

export interface ModelProviderLogoProps {
  brandId: ModelProviderBrandId;
  className?: string;
}

/** Renders the official colored brand logo for an LLM model maker or provider (Chat & Onboarding). */
export function ModelProviderLogo({ brandId, className }: ModelProviderLogoProps): JSX.Element {
  const uid = `ks-mp-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const spec = BRAND_LOGO_SPECS[brandId];
  return (
    <span
      data-slot="brand-logo"
      data-model-provider-logo={brandId}
      aria-hidden="true"
      className={className}
    >
      {renderBrandSpec(spec, uid)}
    </span>
  );
}
