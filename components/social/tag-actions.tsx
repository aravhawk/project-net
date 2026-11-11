"use client";

import { useOptimistic, useTransition } from "react";
import { BellSimpleIcon, CheckIcon, SpeakerSlashIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { followTagAction, muteTagAction } from "@/app/actions/mutes";
import { Button } from "@/components/ui/button";

type State = { following: boolean; muted: boolean };

/**
 * Follow and mute buttons on a tag page. Following puts the tag's entries in your Following feed; muting hides
 * them everywhere except this page. The two exclude each other. Both are private.
 */
export function TagActions({ tag, following, muted }: { tag: string; following: boolean; muted: boolean }) {
  const [state, setState] = useOptimistic<State>({ following, muted });
  const [pending, start] = useTransition();

  const toggleFollow = () =>
    start(async () => {
      const on = !state.following;
      setState({ following: on, muted: on ? false : state.muted });
      const res = await followTagAction(tag, on);
      if (!res.ok) toast.error(res.error);
      else toast.success(on ? `Following #${tag}` : `Unfollowed #${tag}`);
    });

  const toggleMute = () =>
    start(async () => {
      const on = !state.muted;
      setState({ muted: on, following: on ? false : state.following });
      const res = await muteTagAction(tag, on);
      if (!res.ok) toast.error(res.error);
      else toast.success(on ? `Muted #${tag}` : `Unmuted #${tag}`);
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
