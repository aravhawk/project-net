"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { VerifyFeedback } from "@/lib/identity/oauth";
import { withoutVerifyParams } from "@/lib/identity/verify-params";
import { cn } from "@/lib/utils";

/**
 * What a GitHub or ORCID sign-in just did. The callback reports it with one-time query parameters; this reads them once
 * (the server passes them in as `feedback`), takes them off the address, and shows the result:
 *   - connected: a toast. The account list on the page is read from the database, so it already shows the new account.
 *   - failed: a box that stays on screen, because the member may want to copy the error code or send the report.
 * The message is held in state, so removing the parameters does not remove the box. A reload gives the normal page.
 */
export function VerifyNotice({ feedback, canReport }: { feedback: VerifyFeedback | null; canReport: boolean }) {
  const [shown] = useState(feedback);

  useEffect(() => {
    if (!shown) return;
    const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const clean = withoutVerifyParams(here);
    // Keep the router's own history state, and do not navigate: this only rewrites the address.
    if (clean !== here) window.history.replaceState(window.history.state, "", clean);
    // A fixed id so React's double effect in development shows one toast, not two.
    if (shown.tone === "ok") toast.success(shown.message, { id: "verify-notice" });
  }, [shown]);

  if (!shown || shown.tone === "ok") return null;
  return (
    <div role="alert" className={cn("mb-6 grid gap-1.5 rounded-md border border-danger/40 bg-danger-wash px-3.5 py-2.5 text-[14px] leading-snug text-danger")}>
      <p>{shown.message}</p>
      {shown.code ? (
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[13px]">
          <span className="font-mono">Error {shown.code}</span>
          {/* Sending it is the member's choice. Not offered during sign-up, where the report page is not open yet. */}
          {shown.report && canReport ? (
            <a href={shown.report.href} className="underline underline-offset-4">
              Report this error
            </a>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
