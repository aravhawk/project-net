import { SealCheckIcon } from "@phosphor-icons/react/dist/ssr";
import { cn } from "@/lib/utils";

/**
 * The verified checkmark: shown right after a member's name, everywhere the name appears, when they have connected
 * GitHub, ORCID or a domain. It is as tall as the text around it (1em) and sits at the middle of the lowercase
 * letters, the same inline after a name that may wrap as in a flex row next to it. Callers never set its vertical
 * alignment; pass `display` after a name set in the serif display face, whose metrics differ, and `className` only
 * for spacing.
 */
export function VerifiedMark({ display = false, className }: { display?: boolean; className?: string }) {
  return (
    <SealCheckIcon
      weight="fill"
      role="img"
      aria-label="Verified"
      className={cn("inline-block shrink-0 text-signal", display ? "size-[0.75em] align-[-0.1em]" : "size-[1em] align-[-0.2em]", className)}
    />
  );
}
