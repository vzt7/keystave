/**
 * Keystave Base UI Primitive System — Built on `shadcn/ui` architecture (`data-slot` + CSS custom
 * properties + `cva`-style variant contracts) and customized for Keystave's **Editorial Obsidian**
 * design system (`DESIGN.md`).
 *
 * Key Invariants:
 * 1. **Zero Left-Border Highlights**: All components (`Badge`, `Card`, `Alert`, `TabsTrigger`, `Button`)
 *    strictly use uniform 4-sided `1px solid var(--border)` hairlines and communicate semantic status via
 *    `5px` circular indicator dots (`data-slot="badge-dot"`) or surface/text shifts — never `border-left: 2px`.
 * 2. **Cool Editorial Obsidian Palette**: Cool obsidian surfaces (`#060608` → `#0b0b0e` → `#0d0d12` → `#14141a` → `#181820`)
 *    paired with crisp `#f4f4f8` ink, ivory primary CTA (`#faf9f5` on `#141413`), and cool hairline borders (`#1f1f27` / `#30303d`).
 */

export const SHADCN_EDITORIAL_OBSIDIAN_TOKENS = {
  "--background": "#0b0b0e",
  "--foreground": "#f4f4f8",
  "--card": "#0d0d12",
  "--card-foreground": "#f4f4f8",
  "--popover": "#0d0d12",
  "--popover-foreground": "#f4f4f8",
  "--primary": "#faf9f5",
  "--primary-hover": "#e2e1dd",
  "--primary-foreground": "#141413",
  "--secondary": "#14141a",
  "--secondary-foreground": "#d4d4df",
  "--muted": "#060608",
  "--muted-foreground": "#9696a3",
  "--accent": "#181820",
  "--accent-foreground": "#f4f4f8",
  "--destructive": "#f43f5e",
  "--destructive-foreground": "#fda4af",
  "--border": "#1f1f27",
  "--border-strong": "#30303d",
  "--input": "#060608",
  "--ring": "#30303d",
  "--radius-xs": "4px",
  "--radius-sm": "6px",
  "--radius-md": "8px",
  "--radius-lg": "12px",
  "--radius-xl": "14px",
} as const;

export type ShadcnButtonVariant = "default" | "primary" | "secondary" | "outline" | "ghost" | "coral";
export type ShadcnButtonSize = "default" | "sm" | "xs" | "icon";

export type ShadcnBadgeVariant = "default" | "secondary" | "outline" | "active";
export type ShadcnSemanticTone =
  | "neutral"
  | "emerald"
  | "amber"
  | "rose"
  | "indigo"
  | "sky"
  | "coral";

/**
 * Concatenates class names cleanly (equivalent to `shadcn/ui`'s `cn(...)` utility).
 */
export function cn(...inputs: Array<string | false | null | undefined>): string {
  return inputs.filter(Boolean).join(" ");
}

/**
 * `cva`-style class resolver for `shadcn/ui` Button adapted to Editorial Obsidian.
 */
export function shadcnButtonVariants(opts?: {
  variant?: ShadcnButtonVariant;
  size?: ShadcnButtonSize;
  className?: string;
}): string {
  const variant = opts?.variant ?? "default";
  const size = opts?.size ?? "default";
  return cn(
    "ks-ui-button",
    `ks-ui-button--${variant}`,
    `ks-ui-button--size-${size}`,
    variant === "primary" ? "ks-modal-submit-btn" : "ks-btn",
    opts?.className,
  );
}

/**
 * `cva`-style class resolver for `shadcn/ui` Badge / Blueprint Chip adapted to Editorial Obsidian.
 * Uses uniform 4-sided `1px solid var(--border)` borders and optional `5px` circular status dot
 * (`data-slot="badge-dot"`), with strictly zero left-border highlights.
 */
export function shadcnBadgeVariants(opts?: {
  variant?: ShadcnBadgeVariant;
  tone?: ShadcnSemanticTone;
  active?: boolean;
  className?: string;
}): string {
  const variant = opts?.variant ?? "outline";
  const tone = opts?.tone ?? "neutral";
  return cn(
    "ks-ui-badge",
    "ks-blueprint-chip",
    `ks-ui-badge--${variant}`,
    `ks-ui-badge--tone-${tone}`,
    opts?.active && "is-active active",
    opts?.className,
  );
}

/**
 * Renders a `shadcn/ui` Badge (`data-slot="badge"`) with an optional `5px` circular semantic dot
 * (`data-slot="badge-dot"`) and uniform `1px` border.
 */
export function renderShadcnBadgeHtml(opts: {
  labelHtml: string;
  variant?: ShadcnBadgeVariant;
  tone?: ShadcnSemanticTone;
  active?: boolean;
  dot?: boolean;
  className?: string;
  attrs?: string;
}): string {
  const classes = shadcnBadgeVariants({
    variant: opts.variant,
    tone: opts.tone,
    active: opts.active,
    className: opts.className,
  });
  const dotHtml = opts.dot
    ? `<i class="ks-ui-badge-dot" data-slot="badge-dot" aria-hidden="true"></i>`
    : "";
  const extraAttrs = opts.attrs ? ` ${opts.attrs.trim()}` : "";
  return `<span class="${classes}" data-slot="badge" data-tone="${opts.tone ?? "neutral"}"${extraAttrs}>${dotHtml}${opts.labelHtml}</span>`;
}

/**
 * Renders a `shadcn/ui` Button (`data-slot="button"`).
 */
export function renderShadcnButtonHtml(opts: {
  labelHtml: string;
  variant?: ShadcnButtonVariant;
  size?: ShadcnButtonSize;
  className?: string;
  attrs?: string;
}): string {
  const classes = shadcnButtonVariants({
    variant: opts.variant,
    size: opts.size,
    className: opts.className,
  });
  const extraAttrs = opts.attrs ? ` ${opts.attrs.trim()}` : "";
  return `<button type="button" class="${classes}" data-slot="button"${extraAttrs}>${opts.labelHtml}</button>`;
}

/**
 * Renders a `shadcn/ui` Card container (`data-slot="card"`) with uniform 4-sided 1px border.
 */
export function renderShadcnCardHtml(opts: {
  contentHtml: string;
  titleHtml?: string;
  footerHtml?: string;
  className?: string;
  attrs?: string;
}): string {
  const head = opts.titleHtml
    ? `<div class="ks-ui-card-header" data-slot="card-header">${opts.titleHtml}</div>`
    : "";
  const foot = opts.footerHtml
    ? `<div class="ks-ui-card-footer" data-slot="card-footer">${opts.footerHtml}</div>`
    : "";
  const extraAttrs = opts.attrs ? ` ${opts.attrs.trim()}` : "";
  return `<div class="${cn("ks-ui-card", opts.className)}" data-slot="card"${extraAttrs}>${head}<div class="ks-ui-card-content" data-slot="card-content">${opts.contentHtml}</div>${foot}</div>`;
}

/**
 * Renders a `shadcn/ui` text input (`data-slot="input"`).
 */
export function renderShadcnInputHtml(opts: {
  value?: string;
  placeholder?: string;
  type?: string;
  className?: string;
  attrs?: string;
}): string {
  const type = opts.type ?? "text";
  const valAttr = opts.value !== undefined ? ` value="${opts.value.replace(/"/g, "&quot;")}"` : "";
  const phAttr = opts.placeholder ? ` placeholder="${opts.placeholder.replace(/"/g, "&quot;")}"` : "";
  const extraAttrs = opts.attrs ? ` ${opts.attrs.trim()}` : "";
  return `<input type="${type}" class="${cn("ks-input", "ks-ui-input", opts.className)}" data-slot="input"${valAttr}${phAttr}${extraAttrs} />`;
}

/**
 * Renders a `shadcn/ui` switch toggle (`data-slot="switch"`).
 */
export function renderShadcnSwitchHtml(opts: {
  checked?: boolean;
  labelHtml?: string;
  className?: string;
  attrs?: string;
}): string {
  const checked = Boolean(opts.checked);
  const label = opts.labelHtml ? `<span class="ks-toggle-label">${opts.labelHtml}</span>` : "";
  const extraAttrs = opts.attrs ? ` ${opts.attrs.trim()}` : "";
  return `<button type="button" class="${cn("ks-ui-switch", checked && "active is-enabled", opts.className)}" data-slot="switch" aria-pressed="${checked ? "true" : "false"}"${extraAttrs}><span class="ks-toggle-track" aria-hidden="true"><span class="ks-toggle-thumb" data-slot="switch-thumb"></span></span>${label}</button>`;
}
