import Link from "next/link";
import { SealCheckIcon } from "@phosphor-icons/react/dist/ssr";
import { cn } from "@/lib/utils";

export type MemberRef = {
  id: string;
  handle: string;
  legalName: string;
  memberNo: number;
  avatarUrl: string | null;
  verified: boolean;
};

/** Official name, verified seal, then @handle. Real names are always shown. */
export function MemberName({
  member,
  showHandle = true,
  link = true,
  className,
  handleClassName,
}: {
  member: Pick<MemberRef, "handle" | "legalName" | "verified">;
  showHandle?: boolean;
  link?: boolean;
  className?: string;
  /** Extra classes for the @handle, for example to drop it on narrow screens. */
  handleClassName?: string;
}) {
  const inner = (
    <>
      <span className="truncate font-medium text-ink">{member.legalName}</span>
      {member.verified ? (
        <SealCheckIcon weight="fill" aria-label="Verified" className="size-3.5 shrink-0 text-signal" />
      ) : null}
      {showHandle ? <span className={cn("truncate text-ink-3", handleClassName)}>@{member.handle}</span> : null}
    </>
  );
  const cls = cn("relative z-10 inline-flex min-w-0 items-center gap-1", className);
  return link ? (
    <Link href={`/u/${member.handle}`} className={cn(cls, "hover:[&>span:first-child]:underline underline-offset-2")}>
      {inner}
    </Link>
  ) : (
    <span className={cls}>{inner}</span>
  );
}
