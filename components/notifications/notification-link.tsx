"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { markOpenedAction } from "@/app/actions/notifications";
import { cn } from "@/lib/utils";

/**
 * Notifications opened in this session. markOpenedAction does not revalidate /notifications, so going Back can restore
 * the list as it was rendered; this keeps an opened row from lighting up again.
 */
const opened = new Set<string>();

/**
 * A notification row that links to its target. Clicking it marks the notification (every one folded into the row)
 * as read at once: the highlight and the dot go away immediately, the server is told in the background, and the
 * shell's unread dot is nudged to refresh. Navigation is never delayed or blocked by that call.
 */
export function NotificationLink({
  href,
  ids,
  unread,
  className,
  children,
}: {
  href: string;
  ids: string[];
  unread: boolean;
  className?: string;
  children: ReactNode;
}) {
  const [read, setRead] = useState(() => !unread || ids.every((id) => opened.has(id)));

  function onClick() {
    if (read) return;
    setRead(true);
    ids.forEach((id) => opened.add(id));
    void markOpenedAction(ids)
      .then((res) => {
        if (res.ok) window.dispatchEvent(new Event("focus"));
        else ids.forEach((id) => opened.delete(id));
      })
      .catch(() => {
        ids.forEach((id) => opened.delete(id));
        setRead(false);
      });
  }

  return (
    <Link
      href={href}
      onClick={onClick}
      data-haptic="selection"
      className={cn(
        "relative flex items-start gap-3 px-4 py-3.5 transition-colors duration-700 hover:bg-paper-2 sm:px-6",
        read ? "bg-transparent" : "bg-signal-wash",
        className,
      )}
    >
      {!read ? (
        <>
          <span aria-hidden className="absolute top-[1.4rem] left-1 size-1.5 rounded-full bg-signal sm:left-2.5" />
          <span className="sr-only">Unread. </span>
        </>
      ) : null}
      {children}
    </Link>
  );
}
