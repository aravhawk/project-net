"use client";

import { useState } from "react";
import { CheckIcon, CopyIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { haptic } from "@/lib/haptics";

/** Copies text to the clipboard. Falls back to a hidden textarea where the async clipboard API is unavailable. */
export function CopyButton({
  value,
  label = "Copy",
  copiedMessage = "Copied",
  variant = "outline",
  size = "sm",
  ariaLabel,
  className,
}: {
  value: string;
  label?: string;
  copiedMessage?: string;
  variant?: React.ComponentProps<typeof Button>["variant"];
  size?: React.ComponentProps<typeof Button>["size"];
  ariaLabel?: string;
  className?: string;
}) {
  const [done, setDone] = useState(false);

  async function copy() {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        const el = document.createElement("textarea");
        el.value = value;
        el.setAttribute("readonly", "");
        el.style.position = "fixed";
        el.style.opacity = "0";
        document.body.appendChild(el);
        el.select();
        document.execCommand("copy");
        el.remove();
      }
      setDone(true);
      haptic("success");
      toast.success(copiedMessage);
      window.setTimeout(() => setDone(false), 2000);
    } catch {
      toast.error("Copy failed. Select the text and copy it manually.");
    }
  }

  return (
    <Button type="button" variant={variant} size={size} onClick={copy} aria-label={ariaLabel} className={className}>
      {done ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
      {done ? "Copied" : label}
    </Button>
  );
}
