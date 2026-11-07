"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import { devSkipVerificationAction } from "@/app/actions/verify";
import { Button } from "@/components/ui/button";

/** Development auth only (the parent never renders this with Clerk or in production). */
export function DevSkipVerification() {
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      variant="outline"
      className="h-10"
      disabled={pending}
      aria-busy={pending}
      onClick={() =>
        start(async () => {
          const res = await devSkipVerificationAction();
          if (res && !res.ok) toast.error(res.error);
        })
      }
    >
      {pending ? "Verifying" : "Skip verification (development)"}
    </Button>
  );
}
