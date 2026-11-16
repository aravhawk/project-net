import Link from "next/link";
import { cn } from "@/lib/utils";
import { PROJECT_STATUS_LABEL } from "@/lib/format";
import { buildHref, KIND_PLURAL, type KindParam, type StatusParam } from "@/lib/feed/params";

const KINDS = Object.keys(KIND_PLURAL) as KindParam[];
const STATUSES = Object.keys(PROJECT_STATUS_LABEL) as StatusParam[];

function Chip({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <li>
      <Link
        href={href}
        scroll={false}
        aria-current={active ? "true" : undefined}
        data-haptic="selection"
        className={cn(
          "inline-flex h-10 items-center rounded-md border px-3 text-[13px] whitespace-nowrap transition-colors sm:h-8",
          active ? "border-ink bg-ink text-paper" : "border-rule text-ink-2 hover:border-rule-strong hover:bg-paper-2 hover:text-ink",
        )}
      >
        {children}
      </Link>
    </li>
  );
}

/**
 * Entry kind chips (and project status chips when Projects is selected). Links only, state lives in the URL.
 * `params` are the other query params to preserve.
 */
export function KindFilter({
  path,
  params = {},
  kind,
  status,
  kinds = KINDS,
}: {
  path: string;
  params?: Record<string, string | undefined>;
  kind?: KindParam;
  status?: StatusParam;
  kinds?: KindParam[];
}) {
  const href = (k?: KindParam, s?: StatusParam) => buildHref(path, { ...params, kind: k, status: k === "project" ? s : undefined });
  return (
    <div className="grid gap-2">
      <nav aria-label="Filter by type" className="-mx-4 no-scrollbar overflow-x-auto px-4 sm:mx-0 sm:overflow-visible sm:px-0">
        <ul className="flex w-max items-center gap-1.5 sm:w-auto sm:flex-wrap">
          <Chip href={href()} active={!kind}>
            All
          </Chip>
          {kinds.map((k) => (
            <Chip key={k} href={href(k)} active={kind === k}>
              {KIND_PLURAL[k]}
            </Chip>
          ))}
        </ul>
      </nav>
      {kind === "project" ? (
        <nav aria-label="Filter by status" className="-mx-4 no-scrollbar overflow-x-auto px-4 sm:mx-0 sm:overflow-visible sm:px-0">
          <ul className="flex w-max items-center gap-1.5 sm:w-auto sm:flex-wrap">
            <Chip href={href("project")} active={!status}>
              Any status
            </Chip>
            {STATUSES.map((s) => (
              <Chip key={s} href={href("project", s)} active={status === s}>
                {PROJECT_STATUS_LABEL[s]}
              </Chip>
            ))}
          </ul>
        </nav>
      ) : null}
    </div>
  );
}
