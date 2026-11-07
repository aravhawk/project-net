"use client";

import { useFormStatus } from "react-dom";
import { CircleNotchIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";

/** Submit button that reflects the pending state of its parent form. */
export function SubmitButton({
  children,
  pendingLabel,
  variant = "signal",
  size = "lg",
  className,
  disabled,
  ...rest
}: Omit<React.ComponentProps<typeof Button>, "type"> & { pendingLabel?: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant={variant} size={size} disabled={pending || disabled} aria-busy={pending} className={className} {...rest}>
      {pending ? (
        <>
          <CircleNotchIcon aria-hidden className="animate-spin" />
          {pendingLabel ?? children}
        </>
      ) : (
        children
      )}
    </Button>
  );
}
