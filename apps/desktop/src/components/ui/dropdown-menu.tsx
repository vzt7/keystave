import * as React from "react"
import { Menu as MenuPrimitive } from "@base-ui/react/menu"
import { cn } from "cn"

import { attachSlidingMenuHoverPill } from "#lib/menuHoverPill"
import { hudPortalContainer } from "#lib/portal"

function DropdownMenu({ ...props }: MenuPrimitive.Root.Props) {
  return <MenuPrimitive.Root data-slot="dropdown-menu" {...props} />
}

function DropdownMenuTrigger({ ...props }: MenuPrimitive.Trigger.Props) {
  return (
    <MenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />
  )
}

function DropdownMenuPortal({
  container,
  ...props
}: MenuPrimitive.Portal.Props) {
  return (
    <MenuPrimitive.Portal
      data-slot="dropdown-menu-portal"
      container={container ?? hudPortalContainer()}
      {...props}
    />
  )
}

function DropdownMenuListWithHoverPill({
  children,
}: {
  children: React.ReactNode
}) {
  const listRef = React.useRef<HTMLDivElement>(null)
  const pillRef = React.useRef<HTMLDivElement>(null)

  React.useLayoutEffect(() => {
    const listEl = listRef.current
    const pillEl = pillRef.current
    if (!listEl || !pillEl) return
    return attachSlidingMenuHoverPill(
      listEl,
      pillEl,
      '[data-slot="dropdown-menu-item"]'
    )
  }, [])

  return (
    <div
      ref={listRef}
      data-slot="dropdown-menu-list"
      data-has-hover-pill="true"
      className="relative flex flex-col gap-(--space-menu-gap)"
    >
      <div
        ref={pillRef}
        data-slot="menu-hover-pill"
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 z-0 rounded-(--radius-item) border border-white/[0.06] bg-(--surface-hover-pill) opacity-0 [transition:transform_var(--dur-hover-pill)_var(--ease-spatial),height_var(--dur-hover-pill)_var(--ease-spatial),opacity_var(--dur-interactive)_var(--ease-interactive)] motion-reduce:transition-none"
      />
      {children}
    </div>
  )
}

function DropdownMenuContent({
  className,
  side = "bottom",
  align = "end",
  sideOffset = 6,
  children,
  ...props
}: MenuPrimitive.Popup.Props & {
  side?: MenuPrimitive.Positioner.Props["side"]
  align?: MenuPrimitive.Positioner.Props["align"]
  sideOffset?: number
}) {
  return (
    <DropdownMenuPortal>
      <MenuPrimitive.Positioner
        data-slot="dropdown-menu-positioner"
        positionMethod="fixed"
        side={side}
        align={align}
        sideOffset={sideOffset}
        className="z-50 outline-none"
      >
        <MenuPrimitive.Popup
          data-slot="dropdown-menu-content"
          className={cn(
            "min-w-44 origin-[var(--transform-origin)] rounded-(--radius-menu) border border-(--border-popover) bg-popover p-(--space-menu-inset) text-[12px] text-[#d4d4df] shadow-(--shadow-popover) outline-none [transition:opacity_140ms_cubic-bezier(0.22,1,0.36,1),transform_160ms_cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none data-starting-style:opacity-0 data-starting-style:[transform:translateY(-4px)_scale(0.985)] data-[side=top]:data-starting-style:[transform:translateY(4px)_scale(0.985)] data-ending-style:opacity-0 data-ending-style:[transform:translateY(-2px)_scale(0.985)] data-[side=top]:data-ending-style:[transform:translateY(2px)_scale(0.985)]",
            className
          )}
          {...props}
        >
          <DropdownMenuListWithHoverPill>{children}</DropdownMenuListWithHoverPill>
        </MenuPrimitive.Popup>
      </MenuPrimitive.Positioner>
    </DropdownMenuPortal>
  )
}

function DropdownMenuItem({
  className,
  ...props
}: MenuPrimitive.Item.Props) {
  return (
    <MenuPrimitive.Item
      data-slot="dropdown-menu-item"
      className={cn(
        "relative z-[1] flex w-full cursor-pointer items-center gap-2 rounded-(--radius-item) border border-transparent px-2 py-[6.5px] text-[12px] text-(--text-secondary) outline-none select-none transition-colors duration-150 hover:text-(--text-primary) data-highlighted:text-foreground data-disabled:pointer-events-none data-disabled:opacity-45",
        className
      )}
      {...props}
    />
  )
}

function DropdownMenuGroup({ ...props }: MenuPrimitive.Group.Props) {
  return <MenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />
}

function DropdownMenuGroupLabel({
  className,
  ...props
}: MenuPrimitive.GroupLabel.Props) {
  return (
    <MenuPrimitive.GroupLabel
      data-slot="dropdown-menu-group-label"
      className={cn(
        "relative z-[1] px-2 py-1 text-[11px] font-medium text-[#70707c]",
        className
      )}
      {...props}
    />
  )
}

function DropdownMenuSeparator({
  className,
  ...props
}: MenuPrimitive.Separator.Props) {
  return (
    <MenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn("relative z-[1] my-1 h-px bg-(--border-popover)", className)}
      {...props}
    />
  )
}

export {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuGroupLabel,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
}
