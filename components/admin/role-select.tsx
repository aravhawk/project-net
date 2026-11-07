"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { setRoleAction } from "@/app/actions/admin";
import { Select } from "@/components/ui/field";

/** Member and moderator are the only roles a founder can assign here. The server enforces the same rule. */
export function RoleSelect({ memberId, name, role, disabled }: { memberId: string; name: string; role: "member" | "moderator"; disabled?: boolean }) {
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
        const next = e.target.value as "member" | "moderator";
        const prev = value;
        setValue(next);
        start(async () => {
          const res = await setRoleAction(memberId, next);
          if (!res.ok) {
            setValue(prev);
            toast.error(res.error);
          } else toast.success(next === "moderator" ? `${name} is now a moderator` : `${name} is now a member`);
        });
      }}
      className="h-9 w-full min-w-32 text-[14px]"
    >
      <option value="member">Member</option>
      <option value="moderator">Moderator</option>
    </Select>
  );
}
