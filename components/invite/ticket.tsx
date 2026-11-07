import type { ReactNode } from "react";
import { Mark } from "@/components/shell/wordmark";
import { memberNo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { TicketCodeEntry } from "./ticket-code-entry";

export { TicketCodeEntry };

/**
 * The invitation ticket: paper stock with a perforated stub.
 *
 * Server-safe. The only client code is `TicketCodeEntry`, used by the `entry` variant.
 *
 * ```tsx
 * // Landing: visitor types a code
 * <Ticket variant="entry" />
 *
 * // /join/[code], /invites: show an issued code
 * <Ticket
 *   variant="display"
 *   code="PN-7K2M-QX9D"
 *   inviterName="Name As Registered"
 *   inviterNo={42}
 *   expiresAt={new Date("2026-11-20")}
 *   status="open"          // optional: "open" | "redeemed" | "expired" | "revoked"
 *   actions={<CopyButton />} // optional slot under the code, e.g. copy / revoke
 * />
 * ```
 *
 * Layout: below `sm` the stub is a strip across the top and the perforation runs horizontally;
 * from `sm` up the stub is a column on the right. The two notches are paper-colored half circles,
 * so the ticket should sit on the page background. If it sits on another surface, set
 * `--ticket-ground` on the ticket (or an ancestor) to that surface color.
 */

export type TicketStatus = "open" | "redeemed" | "expired" | "revoked";

type TicketBase = { className?: string };

export type EntryTicketProps = TicketBase & { variant: "entry" };

export type DisplayTicketProps = TicketBase & {
  variant: "display";
  /** Full code, e.g. `PN-7K2M-QX9D`. */
  code: string;
  /** Inviter's official name as registered. */
  inviterName: string;
  /** Inviter's member number (shown as `Member No. 0042`). */
  inviterNo: number;
  /** When the code stops working. Omit when the code does not expire. */
  expiresAt?: Date | string | null;
  /** Defaults to `open`. Anything else dims the code and labels the stub. */
  status?: TicketStatus;
  /** Optional controls rendered beneath the details, inside the ticket body. */
  actions?: ReactNode;
};

export type TicketProps = EntryTicketProps | DisplayTicketProps;

const STATUS_LABEL: Record<Exclude<TicketStatus, "open">, string> = {
  redeemed: "Redeemed",
  expired: "Expired",
  revoked: "Revoked",
};

function Notch({ position }: { position: "a" | "b" }) {
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none absolute z-10 size-[18px] rounded-full border border-rule-strong bg-[var(--ticket-ground,var(--background))]",
        position === "a"
          ? // narrow: left end of the strip's lower edge. sm+: top of the stub's left edge.
            "bottom-0 left-0 -translate-x-1/2 translate-y-1/2 [clip-path:inset(0_0_0_50%)] sm:top-0 sm:bottom-auto sm:-translate-y-1/2 sm:[clip-path:inset(50%_0_0_0)]"
          : // narrow: right end of the strip's lower edge. sm+: bottom of the stub's left edge.
            "right-0 bottom-0 translate-x-1/2 translate-y-1/2 [clip-path:inset(0_50%_0_0)] sm:right-auto sm:left-0 sm:-translate-x-1/2 sm:[clip-path:inset(0_0_50%_0)]",
      )}
    />
  );
}

function Stub({ children }: { children: ReactNode }) {
  return (
    <div
      className={cn(
        "relative order-first flex items-center justify-between gap-4 rounded-t-[3px] bg-paper-2 px-5 py-3",
        "sm:order-none sm:w-[7.25rem] sm:flex-col sm:items-start sm:justify-between sm:rounded-t-none sm:rounded-r-[3px] sm:px-4 sm:py-6",
        // Perforation: a dashed gradient line along the edge facing the body.
        "before:absolute before:inset-x-0 before:bottom-0 before:h-px before:bg-[repeating-linear-gradient(to_right,var(--rule-strong)_0_5px,transparent_5px_10px)]",
        "sm:before:inset-x-auto sm:before:inset-y-0 sm:before:left-0 sm:before:h-auto sm:before:w-px sm:before:bg-[repeating-linear-gradient(to_bottom,var(--rule-strong)_0_5px,transparent_5px_10px)]",
      )}
    >
      <Notch position="a" />
      <Notch position="b" />
      {children}
    </div>
  );
}

function dateParts(value: Date | string) {
  const d = typeof value === "string" ? new Date(value) : value;
  return {
    day: d.toLocaleDateString("en", { day: "numeric", month: "short" }),
    year: String(d.getFullYear()),
  };
}

export function Ticket(props: TicketProps) {
  const status: TicketStatus = props.variant === "display" ? (props.status ?? "open") : "open";
  const spent = status !== "open";

  return (
    <div
      className={cn(
        "relative isolate grid w-full max-w-[36rem] rounded-md border border-rule-strong bg-card shadow-paper sm:grid-cols-[minmax(0,1fr)_auto]",
        props.className,
      )}
     
      data-variant={props.variant}
      data-status={status}
    >
      <div className="min-w-0 p-5 sm:p-7">
        <p className="type-display text-[1.65rem] leading-none text-ink">Invitation</p>

        {props.variant === "entry" ? (
          <TicketCodeEntry className="mt-6" />
        ) : (
          <>
            <div className="mt-6">
              <p className="text-sm font-medium text-ink">Invitation code</p>
              <p
                className={cn(
                  "mt-2 font-mono text-[1.65rem] leading-tight tracking-[0.06em] break-all text-ink sm:text-[2rem]",
                  spent && "text-ink-3 line-through decoration-1",
                )}
              >
                {props.code}
              </p>
            </div>
            <dl className="mt-6 grid gap-x-8 gap-y-4 border-t border-rule pt-5 sm:grid-cols-[minmax(0,1fr)_auto]">
              <div className="min-w-0">
                <dt className="text-[13px] text-ink-3">Invited by</dt>
                <dd className="type-display mt-1 text-xl leading-snug break-words text-ink">{props.inviterName}</dd>
              </div>
              <div>
                <dt className="text-[13px] text-ink-3">Member</dt>
                <dd className="type-meta mt-1.5 text-ink-2">{memberNo(props.inviterNo)}</dd>
              </div>
            </dl>
            {props.actions ? <div className="mt-5 flex flex-wrap items-center gap-2">{props.actions}</div> : null}
          </>
        )}
      </div>

      <Stub>
        <Mark className="size-9 text-[17px]" />
        {props.variant === "entry" ? (
          <p className="type-meta text-ink-2 sm:[text-orientation:mixed] sm:[writing-mode:vertical-rl] sm:rotate-180">
            Single use
          </p>
        ) : (
          <StubStatus status={status} expiresAt={props.expiresAt} />
        )}
      </Stub>
    </div>
  );
}

function StubStatus({ status, expiresAt }: { status: TicketStatus; expiresAt?: Date | string | null }) {
  if (status !== "open") {
    return <p className="type-meta text-ink-2">{STATUS_LABEL[status]}</p>;
  }
  if (!expiresAt) {
    return <p className="type-meta text-ink-2">No expiry</p>;
  }
  const { day, year } = dateParts(expiresAt);
  return (
    <p className="type-meta flex items-baseline gap-2 text-ink-2 sm:grid sm:gap-0.5">
      <span className="sm:text-[11px]">Expires</span>
      <span className="text-ink">{day}</span>
      <span>{year}</span>
    </p>
  );
}
