import { Input as InputPrimitive } from "@base-ui/react/input"
import { cn } from "cn"

function Input({ className, ...props }: InputPrimitive.Props) {
  return (
    <InputPrimitive
      data-slot="input"
      className={cn(
        "flex h-9 w-full min-w-0 rounded-[8px] border border-[#1e1e26] bg-[#060608] px-3 py-1.5 text-[13px] text-[#f4f4f8] transition-colors outline-none placeholder:text-[#5c5c6a] hover:border-[#2c2c38] focus-visible:border-[#3a3a4a] focus-visible:bg-[#0c0c10] focus-visible:ring-2 focus-visible:ring-[#f4f4f8]/10 disabled:pointer-events-none disabled:opacity-45 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/30",
        className
      )}
      {...props}
    />
  )
}

export { Input }
