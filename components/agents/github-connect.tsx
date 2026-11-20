"use client";

import { useEffect, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { GithubLogoIcon } from "@phosphor-icons/react";
import { disconnectGithubAction } from "@/app/actions/agents";
import { Button } from "@/components/ui/button";

const NOTICES: Record<string, string> = {
  unavailable: "GitHub is not connected to this site yet.",
  expired: "That took too long. Start again.",
  denied: "GitHub did not finish the install. Start again.",
  forbidden: "That installation does not belong to your GitHub account.",
  account: "Install Project Network on your own GitHub account. Organization installs are not supported yet.",
  failed: "GitHub did not confirm the install. Try again in a moment.",
};

/** Shows what went wrong on the way back from GitHub once, then drops it from the address so a reload does not repeat it. */
export function ConnectNotice({ notice }: { notice: string | null }) {
  const router = useRouter();
  useEffect(() => {
    if (!notice) return;
    toast.error(NOTICES[notice] ?? NOTICES.failed);
    router.replace("/build/launch-kit");
  }, [notice, router]);
  return null;
}

/** The GitHub connection: a button to install the app, or the account it is installed on with a way to change or remove it. */
export function GithubConnect({ account }: { account: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();

  if (!account) {
    return (
      <div className="grid gap-4 rounded-md border border-rule p-4 sm:p-5">
        <div className="grid gap-1">
          <h2 className="type-display text-[1.25rem] leading-tight text-ink">Connect GitHub</h2>
          <p className="max-w-[60ch] text-[14px] leading-relaxed text-ink-2">
            Install the Project Network app on your GitHub account and pick the repositories to share. Launch Kit reads one public repository at a time and
            can only change it when you open the pull request. You can remove the app whenever you like.
          </p>
        </div>
        <div>
          <Button asChild variant="signal">
            <a href="/api/github/app/connect" data-haptic="tap">
              <GithubLogoIcon aria-hidden />
              Connect GitHub
            </a>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-md border border-rule px-4 py-3">
      <p className="flex min-w-0 items-center gap-2 text-[14px] text-ink-2">
        <GithubLogoIcon className="size-4 shrink-0 text-ink-3" aria-hidden />
        <span>Connected as</span>
        <span className="truncate font-mono text-[13px] text-ink">{account}</span>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant="outline" size="sm">
          <a href="/api/github/app/connect">Change repositories</a>
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending}
          data-haptic="tap"
          onClick={() =>
            start(async () => {
              const result = await disconnectGithubAction();
              if (!result.ok) return void toast.error(result.error);
              toast.success("GitHub disconnected");
              router.refresh();
            })
          }
        >
          Disconnect
        </Button>
      </div>
    </div>
  );
}
