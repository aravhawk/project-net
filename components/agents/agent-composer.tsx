"use client";

import { useEffect, useId, useLayoutEffect, useRef } from "react";
import { ArrowUpIcon, ImageIcon, StopIcon, XIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Keys } from "@/components/ui/kbd";
import { useModifierKey } from "@/components/shell/shortcut";
import { SuggestionChips } from "./suggestion-chips";

export type ComposerAttachment = { id: string; name: string; previewUrl?: string };

const ACCEPT = "image/png,image/jpeg,image/webp,image/gif";

/**
 * The prompt box of a build: an autosizing textarea, Cmd or Ctrl plus Enter to send, a stop button that takes the send
 * button's place while the agent runs, attached screenshots, first-prompt suggestions, and the usage estimate under the
 * box. Controlled: the caller owns the text, the attachments and what happens on send and stop.
 */
export function AgentComposer({
  value,
  onValueChange,
  onSubmit,
  onStop,
  running = false,
  disabled = false,
  canSubmit = true,
  placeholder = "What should it do?",
  submitLabel = "Send",
  attachments = [],
  onAttach,
  onRemoveAttachment,
  suggestions,
  estimate,
  offPeak,
  className,
}: {
  value: string;
  onValueChange: (value: string) => void;
  onSubmit: () => void;
  onStop?: () => void;
  running?: boolean;
  disabled?: boolean;
  /** False holds back sending for a reason the caller shows itself, like an address that is not free yet. */
  canSubmit?: boolean;
  placeholder?: string;
  submitLabel?: string;
  attachments?: readonly ComposerAttachment[];
  onAttach?: (files: File[]) => void;
  onRemoveAttachment?: (id: string) => void;
  suggestions?: readonly string[];
  estimate?: React.ReactNode;
  offPeak?: React.ReactNode;
  className?: string;
}) {
  const mod = useModifierKey();
  const inputId = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const canSend = !disabled && !running && canSubmit && value.trim().length > 0;

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const send = () => {
    if (canSend) onSubmit();
  };

  return (
    <div className={cn("grid gap-2", className)}>
      {suggestions && !value && !running ? <SuggestionChips items={suggestions} disabled={disabled} onPick={(text) => onValueChange(text)} /> : null}
      <div
        className={cn(
          "rounded-md border border-input bg-card transition-colors hover:border-ink-3 focus-within:border-signal focus-within:ring-2 focus-within:ring-signal/25",
          disabled && "opacity-60",
        )}
      >
        <label htmlFor={inputId} className="sr-only">
          {placeholder}
        </label>
        <textarea
          id={inputId}
          ref={area}
          rows={1}
          value={value}
          disabled={disabled}
          placeholder={placeholder}
          onChange={(e) => onValueChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              send();
            }
          }}
          onPaste={(e) => {
            const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith("image/"));
            if (files.length && onAttach) {
              e.preventDefault();
              onAttach(files);
            }
          }}
          className="block max-h-52 min-h-[3.25rem] w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-[15px] leading-relaxed text-ink outline-none placeholder:text-ink-3 disabled:cursor-not-allowed"
        />
        {attachments.length ? (
          <ul className="flex flex-wrap gap-2 px-3 pb-1">
            {attachments.map((a) => (
              <li key={a.id} className="flex h-8 max-w-full items-center gap-2 rounded-md border border-rule bg-paper-2 pr-1 pl-1">
                {a.previewUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={a.previewUrl} alt="" className="size-6 rounded-sm object-cover" />
                ) : (
                  <span aria-hidden className="grid size-6 place-items-center rounded-sm bg-paper-3 text-ink-3">
                    <ImageIcon className="size-3.5" />
                  </span>
                )}
                <span className="max-w-40 truncate font-mono text-xs text-ink-2">{a.name}</span>
                <Button type="button" variant="ghost" size="icon-xs" aria-label={`Remove ${a.name}`} onClick={() => onRemoveAttachment?.(a.id)} className="size-6">
                  <XIcon />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex items-center justify-between gap-2 px-2 pb-2">
          <div>
            {onAttach ? (
              <>
                <input
                  ref={fileInput}
                  type="file"
                  accept={ACCEPT}
                  multiple
                  hidden
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    if (files.length) onAttach(files);
                    e.target.value = "";
                  }}
                />
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Attach a screenshot" disabled={disabled} onClick={() => fileInput.current?.click()} data-haptic="selection">
                  <ImageIcon />
                </Button>
              </>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            {mod && !running ? <Keys keys={[mod, "↵"]} className="max-sm:hidden" /> : null}
            {running ? (
              <Button type="button" variant="outline" size="sm" onClick={onStop} data-haptic="tap">
                <StopIcon weight="fill" />
                Stop
              </Button>
            ) : (
              <Button type="button" variant="signal" size="sm" disabled={!canSend} onClick={send} data-haptic="tap" aria-keyshortcuts={mod === "⌘" ? "Meta+Enter" : "Control+Enter"}>
                <ArrowUpIcon weight="bold" />
                {submitLabel}
              </Button>
            )}
          </div>
        </div>
      </div>
      {estimate || offPeak ? (
        <p className="type-meta flex flex-wrap gap-x-3 gap-y-0.5 px-0.5">
          {estimate ? <span>{estimate}</span> : null}
          {offPeak ? <span>{offPeak}</span> : null}
        </p>
      ) : null}
    </div>
  );
}
