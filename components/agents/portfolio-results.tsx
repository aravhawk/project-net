"use client";

import Link from "next/link";
import { DownloadSimpleIcon } from "@phosphor-icons/react";
import { CopyButton } from "@/components/forms/copy-button";
import { Button } from "@/components/ui/button";
import { FORMAT_INFO, draftAsText, parseDraft, sizeOf, type PortfolioDraft } from "@/lib/agents/portfolio";
import type { ArtifactView } from "@/lib/agents/run-view";
import { cn } from "@/lib/utils";

function SourceChip({ id, source }: { id: string; source: PortfolioDraft["sources"][number] | undefined }) {
  const content = (
    <>
      <span className="font-mono text-[12px] text-ink-3">{id}</span>
      <span className="truncate">{source?.label ?? "Missing source"}</span>
    </>
  );
  const className = "inline-flex max-w-full items-center gap-1.5 rounded-md border border-rule px-2 py-1 text-[12px] text-ink-2 transition-colors hover:border-rule-strong hover:text-ink";
  if (!source?.url) return <span className={className}>{content}</span>;
  return source.url.startsWith("/") ? (
    <Link href={source.url} className={className}>
      {content}
    </Link>
  ) : (
    <a href={source.url} target="_blank" rel="noopener noreferrer" className={className}>
      {content}
    </a>
  );
}

/** A source's name in the Sources list, as a link to the entry or commit when it has an address. */
function SourceLink({ source }: { source: PortfolioDraft["sources"][number] }) {
  const className = "text-ink underline decoration-rule-strong underline-offset-2 hover:decoration-ink";
  if (!source.url) return <span>{source.label}</span>;
  return source.url.startsWith("/") ? (
    <Link href={source.url} className={className}>
      {source.label}
    </Link>
  ) : (
    <a href={source.url} target="_blank" rel="noopener noreferrer" className={className}>
      {source.label}
    </a>
  );
}

/**
 * The finished Portfolio draft: every line with its length against the format's limit, the sources it came from as
 * links, and a copy button. "Save as PDF" prints only the block marked pn-print (see globals.css).
 */
export function PortfolioResults({ artifacts, target }: { artifacts: ArtifactView[]; target: string | null }) {
  const draft = parseDraft(artifacts.find((a) => a.type === "portfolio")?.text);
  if (!draft) return null;
  const info = FORMAT_INFO[draft.format];
  const size = sizeOf(draft.format, draft.lines);
  const byId = new Map(draft.sources.map((s) => [s.id, s]));
  const abstract = draft.format === "science_fair";

  return (
    <section className="pn-print mx-4 grid gap-5 sm:mx-6">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2 border-t border-rule pt-5">
        <div className="grid gap-1">
          <h2 className="type-display text-[1.25rem] leading-tight text-ink">{info.label}</h2>
          {target ? <p className="type-meta">For {target}</p> : null}
        </div>
        <div className="pn-no-print flex flex-wrap items-center gap-2">
          {info.totalLimit ? <span className={cn("type-meta", size.total > info.totalLimit && "text-danger")}>{size.total} of {info.totalLimit} {info.unit}</span> : null}
          <CopyButton value={draftAsText(draft)} label="Copy all" ariaLabel={"Copy the " + info.label.toLowerCase()} />
          <Button type="button" variant="outline" size="sm" onClick={() => window.print()} data-haptic="tap">
            <DownloadSimpleIcon aria-hidden />
            Save as PDF
          </Button>
        </div>
      </header>

      {abstract ? (
        <p className="max-w-[68ch] text-[15px] leading-relaxed text-ink">
          {draft.lines.map((l, i) => (
            <span key={i}>
              {l.text}
              <sup className="pn-no-print ml-0.5 font-mono text-[11px] text-ink-3">{l.sources.join(" ")}</sup>{" "}
            </span>
          ))}
        </p>
      ) : (
        <ol className="grid gap-3">
          {draft.lines.map((l, i) => (
            <li key={i} className="grid gap-2 rounded-md border border-rule p-4 print:break-inside-avoid">
              <p className="max-w-[68ch] text-[15px] leading-relaxed text-ink">{l.text}</p>
              <div className="pn-no-print flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                <span className={cn("type-meta", info.lineLimit && size.line[i] > info.lineLimit && "text-danger")}>
                  {info.lineLimit ? size.line[i] + " of " + info.lineLimit : size.line[i]} {info.unit}
                </span>
                <CopyButton value={l.text} label="Copy" ariaLabel={"Copy line " + (i + 1)} />
              </div>
              <ul className="flex flex-wrap gap-1.5" aria-label={"Sources for line " + (i + 1)}>
                {l.sources.map((id) => (
                  <li key={id} className="min-w-0">
                    <SourceChip id={id} source={byId.get(id)} />
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}

      <div className="grid gap-2 border-t border-rule pt-4">
        <h3 className="text-[14px] font-medium text-ink">Sources</h3>
        <ul className="grid gap-1.5">
          {draft.sources.map((s) => (
            <li key={s.id} className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-[13px] text-ink-2">
              <span className="font-mono text-[12px] text-ink-3">{s.id}</span>
              <SourceLink source={s} />
              {s.url && !s.url.startsWith("/") ? <span className="hidden font-mono text-[12px] text-ink-3 print:inline">{s.url}</span> : null}
            </li>
          ))}
        </ul>
        <p className="type-meta">Check each line against its source before you use it. The agent can be wrong, and only you know what you did.</p>
      </div>
    </section>
  );
}
