import type { Metadata } from "next";
import Link from "next/link";
import { ClipboardTextIcon, FunnelIcon } from "@phosphor-icons/react/dist/ssr";
import { requireAdministrator } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { listAuditActions, listAuditLog, type AuditRow } from "@/lib/admin/audit";
import { auditActionLabel } from "@/lib/moderation/labels";
import { pick, type SearchParams } from "@/lib/feed/params";
import { ConsoleSection } from "@/components/admin/section";
import { EmptyState } from "@/components/shell/page";
import { Button } from "@/components/ui/button";
import { Field, Select } from "@/components/ui/field";
import { VerifiedMark } from "@/components/member/verified-mark";

export const metadata: Metadata = { title: "Audit log" };

const stamp = (d: Date) =>
  d.toLocaleString("en", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", hour12: false, timeZone: "UTC" });

export default async function AuditPage({ searchParams }: { searchParams: SearchParams }) {
  await requireAdministrator();
  const sp = await searchParams;
  const db = await getDb();
  const actions = await listAuditActions(db);
  // Only filter by actions that exist or by a group of them; anything else is ignored rather than trusted.
  const groups = [...new Set(actions.filter((a) => a.includes(".")).map((a) => `${a.split(".")[0]}.*`))].sort();
  const requested = pick(sp.action)?.trim();
  const action = requested && (actions.includes(requested) || groups.includes(requested)) ? requested : undefined;
  const pageParam = Number(pick(sp.page));
  const { rows, total, page, pages } = await listAuditLog(db, { action, page: Number.isFinite(pageParam) ? pageParam : 1 });

  const href = (p: number) => {
    const u = new URLSearchParams();
    if (action) u.set("action", action);
    if (p > 1) u.set("page", String(p));
    const s = u.toString();
    return s ? `/admin/audit?${s}` : "/admin/audit";
  };

  return (
    <ConsoleSection title="Audit log" description={`${total.toLocaleString("en")} ${total === 1 ? "entry" : "entries"}${action ? " for this filter" : ""}. Every moderation, admin and invite action is recorded here. Times are UTC.`}>
      <form action="/admin/audit" method="get" role="search" className="flex flex-wrap items-end gap-3 px-4 pb-6 sm:px-6">
        <Field label="Show" htmlFor="a-action" className="w-full max-w-xs">
          <Select id="a-action" name="action" defaultValue={action ?? ""}>
            <option value="">Everything</option>
            {groups.length > 0 ? (
              <optgroup label="Groups">
                {groups.map((g) => (
                  <option key={g} value={g}>
                    All {g.slice(0, -2)} actions
                  </option>
                ))}
              </optgroup>
            ) : null}
            <optgroup label="Actions">
              {actions.map((a) => (
                <option key={a} value={a}>
                  {auditActionLabel(a)}
                </option>
              ))}
            </optgroup>
          </Select>
        </Field>
        <Button type="submit" variant="outline">
          <FunnelIcon aria-hidden /> Filter
        </Button>
        {action ? (
          <Button asChild variant="ghost">
            <Link href="/admin/audit">Clear</Link>
          </Button>
        ) : null}
      </form>

      {rows.length === 0 ? (
        <EmptyState icon={<ClipboardTextIcon />} title="Nothing recorded" body={action ? "No entries match this filter." : "Actions will appear here as they happen."} />
      ) : (
        <ol className="divide-y divide-rule border-y border-rule">
          {rows.map((r) => (
            <li key={r.id}>
              <AuditEntry row={r} />
            </li>
          ))}
        </ol>
      )}

      {pages > 1 ? (
        <nav aria-label="Pages" className="flex items-center justify-between gap-4 px-4 pt-5 sm:px-6">
          <Button asChild={page > 1} variant="outline" size="sm" disabled={page <= 1}>
            {page > 1 ? <Link href={href(page - 1)} rel="prev">Newer</Link> : <span>Newer</span>}
          </Button>
          <p className="type-meta">
            Page {page} of {pages}
          </p>
          <Button asChild={page < pages} variant="outline" size="sm" disabled={page >= pages}>
            {page < pages ? <Link href={href(page + 1)} rel="next">Older</Link> : <span>Older</span>}
          </Button>
        </nav>
      ) : null}
    </ConsoleSection>
  );
}

function AuditEntry({ row: r }: { row: AuditRow }) {
  // Moderation rows carry a reason; bug reports carry the member's one line summary.
  const reason = typeof r.meta.reason === "string" ? r.meta.reason : typeof r.meta.summary === "string" ? r.meta.summary : null;
  const hasMeta = Object.keys(r.meta).length > 0;
  return (
    <div className="grid gap-x-6 gap-y-1 px-4 py-3 sm:px-6 md:grid-cols-[11rem_minmax(0,1fr)_14rem] md:items-baseline">
      <p className="type-meta">
        <time dateTime={r.createdAt.toISOString()}>{stamp(r.createdAt)}</time>
      </p>
      <div className="grid min-w-0 gap-1 text-[15px]">
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <span className="font-medium text-ink">{auditActionLabel(r.action)}</span>
          <span className="font-mono text-[12px] text-ink-3">{r.action}</span>
        </p>
        {reason ? <p className="max-w-[62ch] text-[14px] leading-snug text-ink-2">{reason}</p> : null}
        {hasMeta ? (
          <details className="group">
            <summary className="w-fit cursor-pointer text-[13px] text-ink-3 select-none hover:text-ink">Details</summary>
            <pre className="mt-1.5 max-h-56 overflow-auto rounded-md border border-rule bg-paper-2 p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-words text-ink-2">
              {JSON.stringify(r.meta, null, 2)}
            </pre>
          </details>
        ) : null}
      </div>
      <p className="grid min-w-0 gap-0.5 text-[13px] text-ink-2 md:justify-items-end md:text-right">
        <span className="truncate">
          {r.actor && r.actor.status !== "deleted" ? (
            <Link href={`/mod/members/${r.actor.handle}`} className="hover:text-ink hover:underline">
              {r.actor.legalName}
              {r.actor.verified ? <VerifiedMark className="ml-1 inline-block align-text-bottom" /> : null}
            </Link>
          ) : (
            (r.actor?.legalName ?? "The system")
          )}
        </span>
        {r.target ? (
          <span className="block max-w-full min-w-0 truncate text-ink-3">
            <span className="sr-only">Target: </span>
            {r.target.href ? (
              <Link href={r.target.href} className="text-signal underline underline-offset-2">
                {r.target.label}
              </Link>
            ) : (
              r.target.label
            )}
            {r.target.verified ? <VerifiedMark className="ml-1 inline-block align-text-bottom" /> : null}
          </span>
        ) : null}
      </p>
    </div>
  );
}
