import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-md border border-transparent text-sm font-medium whitespace-nowrap transition-[background-color,border-color,color,transform,scale] duration-150 outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background motion-safe:active:not-aria-[haspopup]:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        /** Ink on paper. The default action. */
        default: "bg-ink text-paper hover:bg-ink/85",
        /** Cobalt signal. Use for the one primary action per view. */
        signal: "bg-signal text-signal-ink hover:bg-signal/90",
        outline: "border-rule-strong bg-transparent text-ink hover:bg-paper-2 aria-expanded:bg-paper-2",
        secondary: "bg-paper-2 text-ink hover:bg-paper-3 aria-expanded:bg-paper-3",
        ghost: "text-ink-2 hover:bg-paper-2 hover:text-ink aria-expanded:bg-paper-2 aria-expanded:text-ink",
        destructive: "bg-danger-wash text-danger hover:bg-danger/15",
        link: "h-auto px-0 text-signal underline-offset-4 hover:underline",
      },
      size: {
        // Below sm every control is at least 40px, the touch target floor.
        default: "h-9 px-4 max-sm:h-10",
        xs: "h-7 gap-1 px-2.5 text-xs max-sm:h-10 [&_svg:not([class*='size-'])]:size-3.5",
        sm: "h-8 px-3 text-[13px] max-sm:h-10",
        lg: "h-11 px-5 text-[15px]",
        icon: "size-9 max-sm:size-10",
        "icon-xs": "size-7 max-sm:size-10 [&_svg:not([class*='size-'])]:size-3.5",
        "icon-sm": "size-8 max-sm:size-10",
        "icon-lg": "size-11",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
