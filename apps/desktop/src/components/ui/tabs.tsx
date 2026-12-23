import * as React from "react"
import { Tabs as TabsPrimitive } from "@base-ui/react/tabs"
import { cn } from "cn"

import { useSlidingTabIndicator } from "#hooks/useSlidingTabIndicator"

function Tabs({ className, ...props }: TabsPrimitive.Root.Props) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      className={cn("flex flex-col gap-3", className)}
      {...props}
    />
  )
}

function TabsList({ className, children, ...props }: TabsPrimitive.List.Props) {
  const listRef = React.useRef<HTMLDivElement>(null)
  const sliderRef = React.useRef<HTMLSpanElement>(null)

  useSlidingTabIndicator(listRef, {
    sliderRef,
    activeSelector: '[role="tab"][aria-selected="true"], [data-selected], [data-active]',
    axis: "both",
  })

  return (
    <TabsPrimitive.List
      ref={listRef}
      data-slot="tabs-list"
      className={cn(
        "group/tabs-list relative inline-flex items-center gap-1 rounded-lg border border-border bg-muted p-1 text-muted-foreground",
        className
      )}
      {...props}
    >
      <span
        ref={sliderRef}
        data-slot="tab-slider"
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-0 z-0 rounded-md border border-white/[0.08] bg-(--surface-hover-pill) opacity-0 [transition:transform_var(--dur-tab-slider)_var(--ease-spatial),width_var(--dur-tab-slider)_var(--ease-spatial),height_var(--dur-tab-slider)_var(--ease-spatial),opacity_var(--dur-interactive)_var(--ease-interactive)] motion-reduce:transition-none"
      />
      {children}
    </TabsPrimitive.List>
  )
}

function TabsTrigger({ className, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      className={cn(
        "relative z-[1] inline-flex items-center justify-center gap-1.5 rounded-md border border-transparent px-2.5 py-1 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors duration-150 outline-none hover:text-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 data-selected:border-border data-selected:bg-accent data-selected:text-foreground group-data-[slider-ready=true]/tabs-list:data-selected:border-transparent group-data-[slider-ready=true]/tabs-list:data-selected:bg-transparent",
        className
      )}
      {...props}
    />
  )
}

function TabsContent({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={cn("outline-none", className)}
      {...props}
    />
  )
}

export { Tabs, TabsContent, TabsList, TabsTrigger }
