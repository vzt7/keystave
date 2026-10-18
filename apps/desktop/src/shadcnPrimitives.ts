/**
 * Keystone Base UI Primitive System — Built on `shadcn/ui` architecture (`data-slot` + CSS custom
 * properties + `cva`-style variant contracts) and customized for Keystone's **Editorial Obsidian**
 * design system (`DESIGN.md`).
 *
 * Key Invariants:
 * 1. **Zero Left-Border Highlights**: All components (`Badge`, `Card`, `Alert`, `TabsTrigger`, `Button`)
 *    strictly use uniform 4-sided `1px solid var(--border)` hairlines and communicate semantic status via
 *    `5px` circular indicator dots (`data-slot="badge-dot"`) or surface/text shifts — never `border-left: 2px`.
 * 2. **Editorial Obsidian Palette**: Warm charcoal-obsidian surfaces (`#0d0d0c` → `#0f0f0e` → `#141413` → `#1c1b19` → `#242320`)
 *    paired with warm parchment-ivory ink (`#faf9f5`) and terracotta/semantic accents.
 */

export const SHADCN_EDITORIAL_OBSIDIAN_TOKENS = {
  "--background": "#0f0f0e",
  "--foreground": "#faf9f5",
  "--card": "#141413",
  "--card-foreground": "#faf9f5",
  "--popover": "#1c1b19",
  "--popover-foreground": "#faf9f5",
  "--primary": "#faf9f5",
  "--primary-foreground": "#141413",
  "--secondary": "#1c1b19",
  "--secondary-foreground": "#d4d2ca",
  "--muted": "#141413",
  "--muted-foreground": "#a09d96",
  "--accent": "#242320",
  "--accent-foreground": "#faf9f5",
  "--destructive": "#f43f5e",
  "--destructive-foreground": "#fda4af",
  "--border": "#262522",
  "--border-strong": "#363430",
  "--input": "#0d0d0c",
  "--ring": "#363430",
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
