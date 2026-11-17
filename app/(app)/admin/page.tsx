import type { Metadata } from "next";
import Link from "next/link";
import { MagnifyingGlassIcon, UsersIcon } from "@phosphor-icons/react/dist/ssr";
import { ROLES } from "@/lib/roles";
import { requireAdministrator } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { listMembers, type AdminMemberRow } from "@/lib/admin/members";
import { pick, type SearchParams } from "@/lib/feed/params";
import { ROLE_LABEL, STATUS_LABEL } from "@/lib/moderation/labels";
import { longDate, memberNo } from "@/lib/format";
import { ConsoleSection, StatusMark, statusTone } from "@/components/admin/section";
import { RoleSelect } from "@/components/admin/role-select";
import { EmptyState } from "@/components/shell/page";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/field";
import { VerifiedMark } from "@/components/member/verified-mark";

export const metadata: Metadata = { title: "Members" };

const STATUSES = ["active", "pending_verification", "suspended", "banned", "deleted"] as const;

function oneOf<T extends string>(v: string | undefined, list: readonly T[]): T | undefined {
  return list.find((x) => x === v);
}

export default async function AdminMembersPage({ searchParams }: { searchParams: SearchParams }) {
  const viewer = await requireAdministrator();
  const sp = await searchParams;
  const q = (pick(sp.q) ?? "").trim().slice(0, 80);
  const role = oneOf(pick(sp.role), ROLES);
  const status = oneOf(pick(sp.status), STATUSES);
  const pageParam = Number(pick(sp.page));
  const { rows, total, page, pages } = await listMembers(await getDb(), {
    q,
    role,
    status,
    page: Number.isFinite(pageParam) ? pageParam : 1,
  });
  const filtered = Boolean(q || role || status);

  const href = (p: number) => {
    const u = new URLSearchParams();
    if (q) u.set("q", q);
    if (role) u.set("role", role);
    if (status) u.set("status", status);
    if (p > 1) u.set("page", String(p));
    const s = u.toString();
    return s ? `/admin?${s}` : "/admin";
  };

  return (
    <ConsoleSection title="Members" description={`${total.toLocaleString("en")} ${total === 1 ? "member" : "members"}${filtered ? " match" : ""}. Open a member to act on their account. Administrators are changed from the command line, not here.`}>
      <form action="/admin" method="get" role="search" className="grid gap-3 px-4 pb-6 sm:grid-cols-2 sm:px-6 lg:grid-cols-[minmax(0,1fr)_11rem_13rem_auto] lg:items-end">
        <Field label="Search" htmlFor="m-q" className="sm:col-span-2 lg:col-span-1">
          <Input id="m-q" name="q" type="search" defaultValue={q} autoComplete="off" />
        </Field>
        <Field label="Role" htmlFor="m-role">
          <Select id="m-role" name="role" defaultValue={role ?? ""}>
            <option value="">All roles</option>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Status" htmlFor="m-status">
          <Select id="m-status" name="status" defaultValue={status ?? ""}>
            <option value="">All statuses</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </Select>
        </Field>
        <div className="flex gap-2">
          <Button type="submit" variant="outline">
            <MagnifyingGlassIcon aria-hidden /> Apply
          </Button>
          {filtered ? (
            <Button asChild variant="ghost">
              <Link href="/admin">Clear</Link>
            </Button>
          ) : null}
        </div>
      </form>

      {rows.length === 0 ? (
        <EmptyState icon={<UsersIcon />} title="No members match" body="Try a shorter search, or clear the filters." />
      ) : (
        <MembersTable rows={rows} viewerId={viewer.id} />
      )}

      {pages > 1 ? (
        <nav aria-label="Pages" className="flex items-center justify-between gap-4 px-4 pt-5 sm:px-6">
          <Button asChild={page > 1} variant="outline" size="sm" disabled={page <= 1}>
            {page > 1 ? <Link href={href(page - 1)} rel="prev">Previous</Link> : <span>Previous</span>}
          </Button>
          <p className="type-meta">
            Page {page} of {pages}
          </p>
          <Button asChild={page < pages} variant="outline" size="sm" disabled={page >= pages}>
            {page < pages ? <Link href={href(page + 1)} rel="next">Next</Link> : <span>Next</span>}
          </Button>
        </nav>
      ) : null}
    </ConsoleSection>
  );
}

/**
 * A real table from md up. Below md each row becomes a stacked block with its own labels (explicit ARIA roles keep
 * the table semantics when the display type changes).
 */
function MembersTable({ rows, viewerId }: { rows: AdminMemberRow[]; viewerId: string }) {
  const cell = "block px-4 py-0.5 before:mr-2 before:text-xs before:text-ink-3 before:content-[attr(data-label)] md:table-cell md:px-3 md:py-3 md:align-middle md:before:content-none";
  return (
    <div className="overflow-x-auto border-y border-rule">
      <table role="table" className="block w-full text-left text-[14px] md:table">
        <caption className="sr-only">Members</caption>
        <thead role="rowgroup" className="hidden md:table-header-group">
          <tr role="row" className="border-b border-rule">
            {["No.", "Member", "Role", "Status", "Invited by", "Joined", "Slots"].map((h) => (
              <th key={h} role="columnheader" scope="col" className="type-meta px-3 py-2.5 font-normal first:pl-6 last:pr-6">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup" className="block divide-y divide-rule md:table-row-group">
          {rows.map((m) => {
            const editable = m.role !== "founder" && m.id !== viewerId && m.status !== "deleted" && (m.status === "active" || m.role === "moderator" || m.role === "outreach");
            const former = m.status === "deleted";
            return (
              <tr key={m.id} role="row" className="grid gap-1.5 py-4 transition-colors hover:bg-paper-2/50 md:table-row md:py-0">
                <td role="cell" className={`${cell} type-meta md:pl-6`}>
                  {memberNo(m.memberNo)}
                </td>
                <td role="cell" className={`${cell} md:max-w-[17rem]`}>
                  <Link href={`/mod/members/${m.handle}`} className="grid min-w-0 gap-0.5 hover:[&>span:first-child]:underline">
                    <span className="flex min-w-0 items-center gap-1">
                      <span className="truncate font-medium text-ink">{m.legalName}</span>
                      {m.verified ? <VerifiedMark /> : null}
                    </span>
                    <span className="truncate text-[13px] text-ink-3">
                      {former ? "Deleted account" : <>@{m.handle} <span className="hidden lg:inline">· {m.email}</span></>}
                    </span>
                  </Link>
                </td>
                <td role="cell" data-label="Role" className={`${cell} md:w-44`}>
                  {m.role === "founder" ? (
                    <span className="text-ink-2">Administrator</span>
                  ) : editable ? (
                    <RoleSelect memberId={m.id} name={m.legalName} role={m.role} />
                  ) : (
                    <span className="text-ink-2">{ROLE_LABEL[m.role]}</span>
                  )}
                </td>
                <td role="cell" data-label="Status" className={cell}>
                  <StatusMark tone={statusTone(m.status)}>{STATUS_LABEL[m.status]}</StatusMark>
                </td>
                <td role="cell" data-label="Invited by" className={`${cell} md:max-w-[12rem]`}>
                  {m.inviter ? (
                    <Link href={`/mod/members/${m.inviter.handle}`} className="text-ink-2 hover:text-ink hover:underline">
                      {m.inviter.legalName}
                      {m.inviter.verified ? <VerifiedMark className="ml-1 inline-block align-text-bottom" /> : null}
                    </Link>
                  ) : (
                    <span className="text-ink-3">Founding</span>
                  )}
                </td>
                <td role="cell" data-label="Joined" className={`${cell} type-meta whitespace-nowrap`}>
                  {longDate(m.createdAt)}
                </td>
                <td role="cell" data-label="Slots" className={`${cell} type-meta whitespace-nowrap md:pr-6`}>
                  {m.slots.cap === null ? `${m.slots.used}, unlimited` : `${m.slots.used} of ${m.slots.cap}`}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
