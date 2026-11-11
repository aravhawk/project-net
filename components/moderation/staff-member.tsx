import { MemberName } from "@/components/member/member-name";
import type { StaffRef } from "@/lib/moderation/queries";

/** A member in a staff view. Deleted accounts are tombstones: plain "Former member", no profile link. */
export function StaffMember({ member, showHandle = true, link = true }: { member: StaffRef; showHandle?: boolean; link?: boolean }) {
  if (member.status === "deleted") return <span className="font-medium text-ink-3">Former member</span>;
  return <MemberName member={member} showHandle={showHandle} link={link} />;
}
