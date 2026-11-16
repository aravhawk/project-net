"use client";

import { useEffect, useState } from "react";
import type { VerifyFeedback } from "@/lib/identity/oauth";
import { VERIFY_FLASH_COOKIE } from "@/lib/identity/verify-flash";
import { cn } from "@/lib/utils";

/**
 * What a GitHub or ORCID sign-in just did: "ORCID is connected", or the error code. The server reads it from a
 * short-lived cookie (lib/identity/verify-flash.ts) and passes it in; this shows it and clears the cookie, so a reload
 * shows the page without it. The message is held in state, so it stays on screen until the member leaves or reloads.
 */
export function VerifyNotice({ feedback, canReport }: { feedback: VerifyFeedback | null; canReport: boolean }) {
  const [shown] = useState(feedback);

  useEffect(() => {
    if (!shown) return;
    // The cookie was set for this page's path, so clearing it needs the same path.
    document.cookie = `${VERIFY_FLASH_COOKIE}=; Max-Age=0; Path=${window.location.pathname}; SameSite=Lax`;
  }, [shown]);

  if (!shown) return null;
  return (
    <div
      role={shown.tone === "error" ? "alert" : "status"}
      className={cn(
        "mb-6 grid gap-1.5 rounded-md border px-3.5 py-2.5 text-[14px] leading-snug",
        shown.tone === "error" ? "border-danger/40 bg-danger-wash text-danger" : "border-signal/30 bg-signal-wash text-ink",
      )}
    >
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
