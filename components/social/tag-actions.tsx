"use client";

import { useTransition } from "react";
import { BellSimpleIcon, CheckIcon, SpeakerSlashIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { followTagAction, muteTagAction } from "@/app/actions/mutes";
import { Button } from "@/components/ui/button";
import { useSyncedState } from "@/lib/use-synced-state";
import { haptic } from "@/lib/haptics";

/**
 * Follow and mute buttons on a tag page. Following puts the tag's entries in your Following feed; muting hides
 * them everywhere except this page. The two exclude each other. Both are private.
 */
export function TagActions({ tag, following, muted }: { tag: string; following: boolean; muted: boolean }) {
  const [isFollowing, setFollowing] = useSyncedState(following);
  const [isMuted, setMuted] = useSyncedState(muted);
  const state = { following: isFollowing, muted: isMuted };
  const [pending, start] = useTransition();

  const toggleFollow = () =>
    start(async () => {
      const on = !state.following;
      haptic(on ? "success" : "selection");
      const before = { following: isFollowing, muted: isMuted };
      setFollowing(on);
      if (on) setMuted(false);
      const res = await followTagAction(tag, on);
      if (!res.ok) {
        setFollowing(before.following);
        setMuted(before.muted);
        toast.error(res.error);
      } else toast.success(on ? `Following #${tag}` : `Unfollowed #${tag}`);
    });

  const toggleMute = () =>
    start(async () => {
      const on = !state.muted;
      haptic("selection");
      const before = { following: isFollowing, muted: isMuted };
      setMuted(on);
      if (on) setFollowing(false);
      const res = await muteTagAction(tag, on);
      if (!res.ok) {
        setFollowing(before.following);
        setMuted(before.muted);
        toast.error(res.error);
      } else toast.success(on ? `Muted #${tag}` : `Unmuted #${tag}`);
    });

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant={state.following ? "secondary" : "default"} aria-pressed={state.following} disabled={pending} onClick={toggleFollow}>
        {state.following ? <CheckIcon weight="bold" /> : <BellSimpleIcon />}
        Follow tag
      </Button>
      <Button type="button" variant={state.muted ? "secondary" : "outline"} aria-pressed={state.muted} disabled={pending} onClick={toggleMute}>
        {state.muted ? <SpeakerSlashIcon weight="fill" /> : <SpeakerSlashIcon />}
        Mute tag
      </Button>
    </div>
  );
}
