"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { haptic } from "@/lib/haptics";
import { setRoleAction } from "@/app/actions/admin";
import { Select } from "@/components/ui/field";
import type { AssignableRole } from "@/lib/roles";

const ROLE_ARTICLE: Record<AssignableRole, string> = { member: "a member", outreach: "on outreach", moderator: "a moderator" };

/** Member, outreach and moderator are the only roles an administrator can assign here. The server enforces the same rule. */
export function RoleSelect({ memberId, name, role, disabled }: { memberId: string; name: string; role: AssignableRole; disabled?: boolean }) {
  const [value, setValue] = useState(role);
  const [pending, start] = useTransition();
  // Follow the server after a refresh.
  const [seen, setSeen] = useState(role);
  if (seen !== role) {
    setSeen(role);
    setValue(role);
  }
  return (
    <Select
      aria-label={`Role for ${name}`}
      value={value}
      disabled={disabled || pending}
      onChange={(e) => {
        const next = e.target.value as AssignableRole;
        const prev = value;
        haptic("selection");
        setValue(next);
        start(async () => {
          const res = await setRoleAction(memberId, next);
          if (!res.ok) {
            setValue(prev);
            toast.error(res.error);
          } else toast.success(`${name} is now ${ROLE_ARTICLE[next]}`);
        });
      }}
      className="h-9 w-full min-w-32 text-[14px]"
    >
      <option value="member">Member</option>
      <option value="outreach">Outreach</option>
      <option value="moderator">Moderator</option>
    </Select>
  );
}
