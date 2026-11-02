// Renders one of the trusted SVG constants in `icons.ts`. Generated shadcn/ui components use it instead
// of lucide-react, so the HUD keeps one icon set (docs/engineering/hud-react-migration.md §8).
import { cn } from "cn";
import type { ComponentProps } from "react";
import { Icons } from "../icons.ts";

export type IconName = keyof typeof Icons;

type IconProps = { name: IconName } & Omit<ComponentProps<"span">, "children" | "dangerouslySetInnerHTML">;

export function Icon({ name, className, ...props }: IconProps) {
  return (
    <span
      data-slot="icon"
      aria-hidden="true"
      className={cn("inline-flex shrink-0 items-center justify-center", className)}
      {...props}
      // Static markup from `icons.ts` is one of the allowlisted `dangerouslySetInnerHTML` uses (§4.5).
      dangerouslySetInnerHTML={{ __html: Icons[name] }}
    />
  );
}
