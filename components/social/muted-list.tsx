"use client";

import { useId, useState, useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { muteMemberAction, muteTagAction } from "@/app/actions/mutes";
import type { MemberRef } from "@/components/member/member-name";
import { MemberName } from "@/components/member/member-name";
import { Avatar } from "@/components/member/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";

/**
 * Muted members and tags, with Unmute on each row and a field to mute a tag by name. For Settings.
 * Muting is private: the other side is never told, and direct links to their work still open.
 */
export function MutedList({ members: initialMembers, tags: initialTags }: { members: MemberRef[]; tags: string[] }) {
  const uid = useId();
  const [members, setMembers] = useState(initialMembers);
  const [tags, setTags] = useState(initialTags);
  const [tagText, setTagText] = useState("");
  const [tagError, setTagError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const unmuteMember = (m: MemberRef) =>
    start(async () => {
      const res = await muteMemberAction(m.id, false);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setMembers((list) => list.filter((x) => x.id !== m.id));
      toast.success(`Unmuted ${m.legalName}`);
    });

  const unmuteTag = (tag: string) =>
    start(async () => {
      const res = await muteTagAction(tag, false);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setTags((list) => list.filter((x) => x !== tag));
      toast.success(`Unmuted #${tag}`);
    });

  const addTag = (e: React.FormEvent) => {
    e.preventDefault();
    if (!tagText.trim()) return;
    setTagError(null);
    start(async () => {
      const res = await muteTagAction(tagText, true);
      if (!res.ok) {
        setTagError(res.error);
        return;
      }
      setTags((list) => (list.includes(res.data) ? list : [res.data, ...list]));
      setTagText("");
      toast.success(`Muted #${res.data}`);
    });
  };

  return (
    <div className="grid gap-8">
      <section aria-labelledby={`${uid}-members`} className="grid gap-3">
        <h3 id={`${uid}-members`} className="text-sm font-semibold text-ink">
          Members
        </h3>
        {members.length === 0 ? (
          <p className="max-w-[56ch] text-sm leading-relaxed text-ink-3">
            You have not muted any members. To mute someone, open their profile and use the menu next to Follow.
          </p>
        ) : (
          <ul className="divide-y divide-rule border-y border-rule">
            {members.map((m) => (
              <li key={m.id} className="flex items-center gap-3 py-2.5">
                <Avatar name={m.legalName} src={m.avatarUrl} size={32} />
                <MemberName member={m} showHandle className="min-w-0 flex-1 text-sm" />
                <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => unmuteMember(m)} aria-label={`Unmute ${m.legalName}`}>
                  Unmute
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby={`${uid}-tags`} className="grid gap-3">
        <h3 id={`${uid}-tags`} className="text-sm font-semibold text-ink">
          Tags
        </h3>
        {tags.length === 0 ? (
          <p className="max-w-[56ch] text-sm leading-relaxed text-ink-3">You have not muted any tags. Mute one from its tag page, or add one below.</p>
        ) : (
          <ul className="divide-y divide-rule border-y border-rule">
            {tags.map((t) => (
              <li key={t} className="flex items-center gap-3 py-2.5">
                <Link href={`/search?tag=${encodeURIComponent(t)}`} className="min-w-0 flex-1 truncate font-mono text-sm text-ink hover:underline">
                  #{t}
                </Link>
                <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => unmuteTag(t)} aria-label={`Unmute tag ${t}`}>
                  Unmute
                </Button>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={addTag} noValidate className="grid gap-1.5">
          <label htmlFor={`${uid}-add`} className="text-sm font-medium text-ink">
            Mute a tag
          </label>
          <div className="flex gap-2">
            <Input
              id={`${uid}-add`}
              value={tagText}
              onChange={(e) => {
                setTagText(e.target.value);
                if (tagError) setTagError(null);
              }}
              placeholder="crypto"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="off"
              aria-invalid={tagError ? true : undefined}
              aria-describedby={tagError ? `${uid}-add-error` : undefined}
              className="min-w-0 flex-1 font-mono"
            />
            <Button type="submit" variant="outline" disabled={pending || !tagText.trim()}>
              Mute
            </Button>
          </div>
          {tagError ? (
            <p id={`${uid}-add-error`} role="alert" className="text-[13px] text-danger">
              {tagError}
            </p>
          ) : null}
        </form>
      </section>
    </div>
  );
}
