import "katex/dist/katex.min.css";
import { cn } from "@/lib/utils";

/**
 * Renders HTML produced by lib/markdown.ts renderMarkdown (already sanitized server-side).
 * Never pass anything that did not come from renderMarkdown.
 */
export function Prose({ html, className, large = false }: { html: string; className?: string; large?: boolean }) {
  return (
    <div
      className={cn("prose-pn", large && "text-[1.0625rem] leading-[1.75] md:text-[1.125rem]", className)}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
