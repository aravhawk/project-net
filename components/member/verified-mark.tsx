import { SealCheckIcon } from "@phosphor-icons/react/dist/ssr";
import { cn } from "@/lib/utils";

/**
 * The verified checkmark: shown right after a member's name, everywhere the name appears, when they have connected
 * GitHub, ORCID or a domain. Decorative size by default; pass a class to scale it (a profile title, for example).
 */
export function VerifiedMark({ className }: { className?: string }) {
  return <SealCheckIcon weight="fill" role="img" aria-label="Verified" className={cn("size-3.5 shrink-0 text-signal", className)} />;
}
