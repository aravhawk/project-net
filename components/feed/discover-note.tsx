import { CaretDownIcon } from "@phosphor-icons/react/dist/ssr";

/** The documented Discover formula, in plain language. */
export function DiscoverNote() {
  return (
    <details className="group text-[13px]">
      <summary className="inline-flex h-10 cursor-pointer list-none items-center gap-1.5 text-ink-2 hover:text-ink sm:h-8 [&::-webkit-details-marker]:hidden">
        How Discover works
        <CaretDownIcon aria-hidden className="size-3.5 transition-transform group-open:rotate-180" />
      </summary>
      <div className="grid max-w-[60ch] gap-2 pb-2 leading-relaxed text-ink-2">
        <p>The same for everyone. Recent work, ranked by signals and discussion. Nothing about you is used.</p>
        <p className="font-mono text-xs text-ink-3">score = (1 + signals + 2 × comments) / (hours + 2)^1.4</p>
      </div>
    </details>
  );
}
