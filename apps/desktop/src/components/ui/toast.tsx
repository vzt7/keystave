import * as React from "react"
import { Toast as ToastPrimitive } from "@base-ui/react/toast"
import { cn } from "cn"

import { Icon } from "#components/icon"
import { Button } from "#components/ui/button"
import { hudPortalContainer } from "#lib/portal"
import {
  DEFAULT_TOAST_LIMIT,
  DEFAULT_TOAST_TIMEOUT_MS,
  type KeystaveToastData,
  notifyToastProviderMounted,
  toastManager as toast,
} from "#lib/toast"

function ToastProvider({ ...props }: ToastPrimitive.Provider.Props) {
  return <ToastPrimitive.Provider data-slot="toast-provider" {...props} />
}

function ToastPortal({ container, ...props }: ToastPrimitive.Portal.Props) {
  return (
    <ToastPrimitive.Portal
      data-slot="toast-portal"
      container={container ?? hudPortalContainer()}
      {...props}
    />
  )
}

function ToastViewport({ className, ...props }: ToastPrimitive.Viewport.Props) {
  return (
    <ToastPrimitive.Viewport
      data-slot="toast-viewport"
      className={cn(
        "pointer-events-none fixed top-auto right-4 bottom-[46px] left-auto z-[80] w-[min(340px,calc(100vw-32px))] outline-none",
        className
      )}
      {...props}
    />
  )
}

function Toast({ className, ...props }: ToastPrimitive.Root.Props) {
  return (
    <ToastPrimitive.Root
      data-slot="toast"
      className={cn(
        "group/toast pointer-events-auto absolute right-0 bottom-0 z-[calc(1000-var(--toast-index,0))] w-full origin-bottom rounded-lg border border-border bg-card text-card-foreground shadow-[0_12px_32px_rgba(0,0,0,0.72)] will-change-transform outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
        "[--gap:0.5rem] [--height:var(--toast-frontmost-height,var(--toast-height))] [--offset-y:calc(var(--toast-offset-y,0px)*-1+calc(var(--toast-index,0)*var(--gap)*-1)+var(--toast-swipe-movement-y,0px))] [--peek:0.5rem] [--scale:calc(max(0,1-(var(--toast-index,0)*0.05)))] [--shrink:calc(1-var(--scale))]",
        "h-(--height) [transform:translateX(var(--toast-swipe-movement-x,0px))_translateY(calc(var(--toast-swipe-movement-y,0px)-(var(--toast-index,0)*var(--peek))-(var(--shrink)*var(--height))))_scale(var(--scale))] [transition:transform_260ms_cubic-bezier(0.22,1,0.36,1),opacity_200ms_ease,height_150ms_cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
        "after:absolute after:top-full after:left-0 after:h-[calc(var(--gap)+1px)] after:w-full after:content-['']",
        "data-expanded:h-(--toast-height) data-expanded:[transform:translateX(var(--toast-swipe-movement-x,0px))_translateY(var(--offset-y))]",
        "data-limited:opacity-0 data-starting-style:opacity-0 data-starting-style:[transform:translateY(calc(100%+12px))_scale(0.97)]",
        "[&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:opacity-0 [&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:[transform:translateY(calc(100%+12px))_scale(0.97)]",
        "data-ending-style:opacity-0",
        "data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-movement-y,0px)+150%))]",
        "data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-movement-x,0px)-150%))_translateY(var(--offset-y))]",
        "data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-movement-x,0px)+150%))_translateY(var(--offset-y))]",
        "data-ending-style:data-[swipe-direction=up]:[transform:translateY(calc(var(--toast-swipe-movement-y,0px)-150%))]",
        "data-expanded:data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-movement-y,0px)+150%))]",
        "data-expanded:data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-movement-x,0px)-150%))_translateY(var(--offset-y))]",
        "data-expanded:data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-movement-x,0px)+150%))_translateY(var(--offset-y))]",
        "data-expanded:data-ending-style:data-[swipe-direction=up]:[transform:translateY(calc(var(--toast-swipe-movement-y,0px)-150%))]",
        className
      )}
      {...props}
    />
  )
}

function ToastContent({ className, ...props }: ToastPrimitive.Content.Props) {
  return (
    <ToastPrimitive.Content
      data-slot="toast-content"
      className={cn(
        "flex items-center gap-2 overflow-hidden px-3 py-2 text-xs transition-opacity duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] data-behind:pointer-events-none data-behind:opacity-0 data-expanded:pointer-events-auto data-expanded:opacity-100",
        className
      )}
      {...props}
    />
  )
}

function ToastBadge({
  badge,
  type,
  className,
}: {
  badge?: string
  type?: string
  className?: string
}) {
  const dotClass =
    type === "error"
      ? "bg-[#f43f5e]"
      : type === "warning"
        ? "bg-[#f59e0b]"
        : type === "success"
          ? "bg-[#10b981]"
          : type === "info"
            ? "bg-[#38bdf8]"
            : null

  if (!badge && !dotClass && type !== "loading") {
    return null
  }

  return (
    <span
      data-slot="toast-badge"
      data-tone={type ?? "default"}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-[4px] border border-border bg-input px-1.5 py-0.5 font-mono text-[11px] leading-tight font-medium whitespace-nowrap text-foreground",
        className
      )}
    >
      {type === "loading" ? (
        <Icon name="sync" className="size-3 animate-spin text-muted-foreground" />
      ) : dotClass ? (
        <i
          data-slot="toast-dot"
          aria-hidden="true"
          className={cn("inline-block size-[4.5px] shrink-0 rounded-full", dotClass)}
        />
      ) : null}
      {badge ? <span>{badge}</span> : null}
    </span>
  )
}

function ToastTitle({ className, ...props }: ToastPrimitive.Title.Props) {
  return (
    <ToastPrimitive.Title
      data-slot="toast-title"
      className={cn(
        "line-clamp-3 min-w-0 text-xs leading-snug font-normal break-words text-foreground",
        className
      )}
      {...props}
    />
  )
}

function ToastDescription({
  className,
  ...props
}: ToastPrimitive.Description.Props) {
  return (
    <ToastPrimitive.Description
      data-slot="toast-description"
      className={cn(
        "line-clamp-3 min-w-0 text-[11.5px] leading-snug break-words text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

function ToastAction({
  className,
  render = <Button variant="outline" size="xs" />,
  ...props
}: ToastPrimitive.Action.Props) {
  return (
    <ToastPrimitive.Action
      data-slot="toast-action"
      render={render}
      className={cn("shrink-0", className)}
      {...props}
    />
  )
}

function ToastClose({
  className,
  children,
  render = <Button variant="ghost" size="icon-xs" />,
  ...props
}: ToastPrimitive.Close.Props) {
  return (
    <ToastPrimitive.Close
      data-slot="toast-close"
      aria-label="Close toast"
      render={render}
      className={cn(
        "relative -mr-1 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/toast:opacity-100 group-data-expanded/toast:opacity-100 hover:text-foreground focus-visible:opacity-100",
        className
      )}
      {...props}
    >
      {children ?? <Icon name="close" />}
    </ToastPrimitive.Close>
  )
}

function ToastList() {
  const { toasts } = ToastPrimitive.useToastManager<KeystaveToastData>()

  return toasts.map((toastItem) => (
    <Toast key={toastItem.id} toast={toastItem}>
      <ToastContent>
        <ToastBadge badge={toastItem.data?.badge} type={toastItem.type} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <ToastTitle />
          <ToastDescription />
        </div>
        <ToastAction />
        <ToastClose />
      </ToastContent>
    </Toast>
  ))
}

function ToastManagerReadySync() {
  React.useEffect(() => notifyToastProviderMounted(), [])
  return null
}

function Toaster({
  children,
  timeout = DEFAULT_TOAST_TIMEOUT_MS,
  limit = DEFAULT_TOAST_LIMIT,
  toastManager = toast,
  ...props
}: ToastPrimitive.Provider.Props) {
  return (
    <>
      <ToastProvider timeout={timeout} limit={limit} toastManager={toastManager} {...props}>
        {children}
        <ToastPortal>
          <ToastViewport>
            <ToastList />
          </ToastViewport>
        </ToastPortal>
      </ToastProvider>
      {toastManager === toast ? <ToastManagerReadySync /> : null}
    </>
  )
}

const createToastManager = ToastPrimitive.createToastManager
const useToastManager = ToastPrimitive.useToastManager

export {
  Toaster,
  Toast,
  ToastAction,
  ToastBadge,
  ToastClose,
  ToastContent,
  ToastDescription,
  ToastPortal,
  ToastProvider,
  ToastTitle,
  ToastViewport,
  createToastManager,
  toast,
  useToastManager,
}
