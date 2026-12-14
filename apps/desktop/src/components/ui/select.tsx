import * as React from "react"
import { Select as SelectPrimitive } from "@base-ui/react/select"
import { cn } from "cn"

import { Icon } from "#components/icon"
import { attachSlidingMenuHoverPill } from "#lib/menuHoverPill"
import { hudPortalContainer } from "#lib/portal"

const Select = SelectPrimitive.Root

function SelectTrigger({
  className,
  children,
  ...props
}: SelectPrimitive.Trigger.Props) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      className={cn(
        "group/select-trigger flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-[8px] border border-[#1e1e26] bg-[#060608] px-2.5 py-1 text-left text-[12.5px] text-[#e4e4ec] transition-colors outline-none hover:border-[#30303d] hover:bg-[#0c0c12] hover:text-[#f4f4f8] data-[popup-open]:border-[#3a3a4a] data-[popup-open]:bg-[#0c0c12] data-[popup-open]:text-[#f4f4f8] focus-visible:border-[#3a3a4a] focus-visible:ring-2 focus-visible:ring-[#f4f4f8]/10 disabled:pointer-events-none disabled:opacity-45",
        className
      )}
      {...props}
    >
      <span className="min-w-0 flex-1 truncate">{children}</span>
      <SelectPrimitive.Icon
        data-slot="select-icon"
        className="shrink-0 text-[#70707c] transition-transform duration-150 group-data-[popup-open]/select-trigger:rotate-180 group-data-[popup-open]/select-trigger:text-[#d4d4df]"
      >
        <Icon name="chevronDown" className="size-3.5" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  )
}

function SelectValue({ className, ...props }: SelectPrimitive.Value.Props) {
  return (
    <SelectPrimitive.Value
      data-slot="select-value"
      className={cn("block truncate", className)}
      {...props}
    />
  )
}

function SelectPortal({ container, ...props }: SelectPrimitive.Portal.Props) {
  return (
    <SelectPrimitive.Portal
      data-slot="select-portal"
      container={container ?? hudPortalContainer()}
      {...props}
    />
  )
}

function SelectListWithHoverPill({ children }: { children: React.ReactNode }) {
  const listRef = React.useRef<HTMLDivElement>(null)
  const pillRef = React.useRef<HTMLDivElement>(null)

  React.useLayoutEffect(() => {
    const listEl = listRef.current
    const pillEl = pillRef.current
    if (!listEl || !pillEl) return
    return attachSlidingMenuHoverPill(listEl, pillEl, '[data-slot="select-item"]')
  }, [])

  return (
    <SelectPrimitive.List
      ref={listRef}
      data-slot="select-list"
      data-has-hover-pill="true"
      className="relative flex flex-col gap-[2px]"
    >
      <div
        ref={pillRef}
        data-slot="menu-hover-pill"
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 z-0 rounded-[6px] border border-white/[0.06] bg-[#181820] opacity-0 [transition:transform_var(--dur-hover-pill)_var(--ease-spatial),height_var(--dur-hover-pill)_var(--ease-spatial),opacity_var(--dur-interactive)_ease] motion-reduce:transition-none"
      />
      {children}
    </SelectPrimitive.List>
  )
}

function SelectContent({
  className,
  children,
  align = "start",
  sideOffset = 4,
  alignItemWithTrigger = false,
  ...props
}: SelectPrimitive.Popup.Props & {
  align?: SelectPrimitive.Positioner.Props["align"]
  sideOffset?: number
  alignItemWithTrigger?: boolean
}) {
  return (
    <SelectPortal>
      <SelectPrimitive.Positioner
        data-slot="select-positioner"
        positionMethod="fixed"
        align={align}
        sideOffset={sideOffset}
        alignItemWithTrigger={alignItemWithTrigger}
        className="z-50 outline-none"
      >
        <SelectPrimitive.Popup
          data-slot="select-content"
          className={cn(
            "max-h-72 min-w-[var(--anchor-width)] origin-[var(--transform-origin)] overflow-y-auto rounded-[10px] border border-[#23232c] bg-[#0d0d12] p-[5px] text-[12px] text-[#d4d4df] shadow-[0_20px_48px_rgba(0,0,0,0.85),0_4px_12px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.05)] outline-none [transition:opacity_140ms_cubic-bezier(0.22,1,0.36,1),transform_160ms_cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none data-starting-style:opacity-0 data-starting-style:[transform:translateY(-4px)_scale(0.985)] data-[side=top]:data-starting-style:[transform:translateY(4px)_scale(0.985)] data-ending-style:opacity-0 data-ending-style:[transform:translateY(-2px)_scale(0.985)] data-[side=top]:data-ending-style:[transform:translateY(2px)_scale(0.985)]",
            className
          )}
          {...props}
        >
          <SelectListWithHoverPill>{children}</SelectListWithHoverPill>
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPortal>
  )
}

function SelectItem({
  className,
  children,
  ...props
}: SelectPrimitive.Item.Props) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        "relative z-[1] flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-[6px] border border-transparent px-2 py-[6.5px] text-[12px] text-[#a1a1aa] outline-none select-none transition-colors duration-150 hover:text-[#f4f4f6] data-highlighted:text-[#f4f4f8] data-selected:border-white/[0.11] data-selected:bg-white/[0.055] data-selected:font-semibold data-selected:text-[#f4f4f8] data-disabled:pointer-events-none data-disabled:opacity-45",
        className
      )}
      {...props}
    >
      <SelectPrimitive.ItemText className="min-w-0 flex-1 truncate">
        {children}
      </SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator className="inline-flex shrink-0 items-center text-[#10b981]">
        <Icon name="check" className="size-3.5" />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  )
}

function SelectGroup({ ...props }: SelectPrimitive.Group.Props) {
  return <SelectPrimitive.Group data-slot="select-group" {...props} />
}

function SelectGroupLabel({
  className,
  ...props
}: SelectPrimitive.GroupLabel.Props) {
  return (
    <SelectPrimitive.GroupLabel
      data-slot="select-group-label"
      className={cn(
        "relative z-[1] px-2 py-1 text-[11px] font-medium text-[#70707c]",
        className
      )}
      {...props}
    />
  )
}

function SelectSeparator({
  className,
  ...props
}: SelectPrimitive.Separator.Props) {
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn("relative z-[1] my-1 h-px bg-[#23232c]", className)}
      {...props}
    />
  )
}

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPortal,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
}
