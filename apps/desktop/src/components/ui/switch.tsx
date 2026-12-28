import { Switch as SwitchPrimitive } from "@base-ui/react/switch"
import { cn } from "cn"

function Switch({ className, children, ...props }: SwitchPrimitive.Root.Props) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn("peer ks-ui-switch", className)}
      {...props}
    >
      {children}
      <span className="ks-toggle-track" aria-hidden="true">
        <SwitchPrimitive.Thumb data-slot="switch-thumb" className="ks-toggle-thumb" />
      </span>
    </SwitchPrimitive.Root>
  )
}

export { Switch }
