"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ArrowUpRightIcon, DownloadSimpleIcon, GitPullRequestIcon } from "@phosphor-icons/react";
import { openLaunchKitPullRequestAction } from "@/app/actions/agents";
import { CopyButton } from "@/components/forms/copy-button";
import { Button } from "@/components/ui/button";
import type { ArtifactView } from "@/lib/agents/run-view";
import { DiffView } from "./diff-view";

export type ReadmeDiff = { path: string; patch: string; additions: number; deletions: number; isNew: boolean };

const POST_LIMITS = { pn: null, x: 280, linkedin: 3000 } as const;
const POST_TITLES = { pn: "Project Network", x: "X", linkedin: "LinkedIn" } as const;

type Posts = Record<keyof typeof POST_LIMITS, string>;

function parsePosts(text: string | undefined): Posts | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<Posts>;
    return typeof value.pn === "string" && typeof value.x === "string" && typeof value.linkedin === "string" ? { pn: value.pn, x: value.x, linkedin: value.linkedin } : null;
  } catch {
    return null;
  }
}

function Section({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="grid gap-3 border-t border-rule pt-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="type-display text-[1.25rem] leading-tight text-ink">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Picture({ runId, artifact, className }: { runId: string; artifact: ArtifactView; className?: string }) {
  const src = `/api/agents/runs/${runId}/artifacts/${artifact.name}`;
  return (
    <figure className="grid gap-2">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt={artifact.label ?? artifact.name} width={artifact.width} height={artifact.height} loading="lazy" className={className ?? "w-full rounded-md border border-rule bg-paper-3"} />
      <figcaption className="flex flex-wrap items-center justify-between gap-2">
        <span className="type-meta">{artifact.label ?? artifact.name}</span>
        <Button asChild variant="outline" size="sm">
          <a href={`${src}?download=1`} download={artifact.name}>
            <DownloadSimpleIcon aria-hidden />
            Download
          </a>
        </Button>
      </figcaption>
    </figure>
  );
}

/**
 * What a finished Launch Kit run hands back: the README as a diff against the one in the repository with the button that
 * opens the pull request, the demo GIF, the covers and the chart, and the launch posts with a copy button and a
 * character count each. Everything shown here comes from the run's artifacts, so it fills in while the run works.
 */
export function LaunchKitResults({
  runId,
  repo,
  artifacts,
  readme,
  prUrl,
  done,
}: {
  runId: string;
  repo: string;
  artifacts: ArtifactView[];
  readme: ReadmeDiff | null;
  prUrl: string | null;
  done: boolean;
}) {
  const [pull, setPull] = useState(prUrl);
  const [pending, start] = useTransition();
  const gif = artifacts.find((a) => a.type === "gif");
  const covers = artifacts.filter((a) => a.type === "cover" || a.type === "chart");
  const posts = parsePosts(artifacts.find((a) => a.type === "posts")?.text);
  const readmeArtifact = artifacts.find((a) => a.type === "readme");

  if (!readmeArtifact && !gif && covers.length === 0 && !posts) return null;

  const open = () =>
    start(async () => {
      const result = await openLaunchKitPullRequestAction(runId);
      if (!result.ok) return void toast.error(result.error);
      setPull(result.data.url);
      toast.success("Pull request opened");
    });

  return (
    <div className="mx-4 grid gap-6 sm:mx-6">
      {readmeArtifact ? (
        <Section
          title="README"
          aside={readme ? <span className="type-meta">{readme.isNew ? "A new file" : "Against the one in the repository now"}</span> : undefined}
        >
          {readme ? <DiffView path={readme.path} status={readme.isNew ? "new" : "changed"} additions={readme.additions} deletions={readme.deletions} patch={readme.patch} collapsedLines={24} /> : null}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-[56ch] text-[14px] leading-relaxed text-ink-2">
              {pull
                ? `The pull request is open on ${repo}. Read it there and merge it when you are happy.`
                : `Opens a pull request on ${repo} with the new README${gif ? " and the demo GIF" : ""}. Nothing changes on your main branch until you merge it.`}
            </p>
            {pull ? (
              <Button asChild variant="outline" size="sm">
                <a href={pull} target="_blank" rel="noopener noreferrer">
                  View the pull request
                  <ArrowUpRightIcon aria-hidden />
                </a>
              </Button>
            ) : (
              <Button type="button" variant="signal" size="sm" disabled={!done || pending} onClick={open} data-haptic="tap">
                <GitPullRequestIcon aria-hidden />
                Open pull request
              </Button>
            )}
          </div>
        </Section>
      ) : null}

      {gif ? (
        <Section title="Demo">
          <div className="max-w-[40rem]">
            <Picture runId={runId} artifact={gif} />
          </div>
        </Section>
      ) : null}

      {covers.length ? (
        <Section title="Covers" aside={<span className="type-meta">Use one as the cover of your project post</span>}>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {covers.map((c) => (
              <Picture key={c.name} runId={runId} artifact={c} />
            ))}
          </div>
        </Section>
      ) : null}

      {posts ? (
        <Section title="Launch posts">
          <div className="grid items-start gap-4 lg:grid-cols-3">
            {(Object.keys(POST_TITLES) as (keyof Posts)[]).map((key) => {
              const limit = POST_LIMITS[key];
              const length = posts[key].length;
              return (
                <article key={key} className="grid content-start gap-3 rounded-md border border-rule p-4">
                  <header className="flex items-baseline justify-between gap-2">
                    <h3 className="text-[15px] font-medium text-ink">{POST_TITLES[key]}</h3>
                    <span className={limit && length > limit ? "type-meta text-danger" : "type-meta"}>{limit ? `${length} of ${limit}` : `${length} characters`}</span>
                  </header>
                  <p className="whitespace-pre-wrap text-[14px] leading-relaxed text-ink-2">{posts[key]}</p>
                  <div>
                    <CopyButton value={posts[key]} label="Copy" ariaLabel={`Copy the ${POST_TITLES[key]} post`} />
                  </div>
                </article>
              );
            })}
          </div>
        </Section>
      ) : null}
    </div>
  );
}
