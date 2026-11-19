import Link from "next/link";
import { ArrowUpRightIcon, GitForkIcon } from "@phosphor-icons/react/dist/ssr";
import { Button } from "@/components/ui/button";

/** The app behind a project: where it runs and the way to remix it. Shown on a project page whose build was published from /build. */
export function ProjectAppBar({ entryId, liveUrl, builtWith }: { entryId: string; liveUrl: string | null; builtWith: "ship_it" | "remix" }) {
  return (
    <section aria-label="App" className="mx-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-md border border-rule px-4 py-3 sm:mx-6">
      <p className="type-meta flex items-center gap-2">
        {liveUrl ? <span aria-hidden className="size-1.5 rounded-full bg-signal" /> : null}
        {builtWith === "remix" ? "Remixed and built with Ship It" : "Built with Ship It"}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {liveUrl?.startsWith("https://") ? (
          <Button asChild variant="outline" size="sm">
            <a href={liveUrl} target="_blank" rel="noopener noreferrer">
              Live app
              <ArrowUpRightIcon aria-hidden />
            </a>
          </Button>
        ) : null}
        <Button asChild variant="signal" size="sm">
          <Link href={`/build/remix/${entryId}`} data-haptic="tap">
            <GitForkIcon aria-hidden />
            Remix
          </Link>
        </Button>
      </div>
    </section>
  );
}
