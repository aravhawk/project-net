import Link from "next/link";
import { VerifiedMark } from "./verified-mark";
import { cn } from "@/lib/utils";

export type MemberRef = {
  id: string;
  handle: string;
  legalName: string;
  memberNo: number;
  avatarUrl: string | null;
  verified: boolean;
};

/** Official name and verified seal. The @handle is opt-in: profiles and staff views show it, feeds and posts do not. */
export function MemberName({
  member,
  showHandle = false,
  link = true,
  className,
}: {
  member: Pick<MemberRef, "handle" | "legalName" | "verified">;
  showHandle?: boolean;
  link?: boolean;
  className?: string;
}) {
  const inner = (
    <>
      <span className="truncate font-medium text-ink">{member.legalName}</span>
      {member.verified ? <VerifiedMark /> : null}
      {showHandle ? <span className={"truncate text-ink-3"}>@{member.handle}</span> : null}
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
