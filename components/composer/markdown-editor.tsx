"use client";

import { useCallback, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Prose } from "@/components/entry/prose";
import { ImageUpload } from "@/components/upload/image-upload";
import { previewMarkdownAction } from "@/app/(app)/new/actions";

type Tab = "write" | "preview";

/**
 * Markdown textarea with Write and Preview tabs. Preview is rendered on the server with the same
 * pipeline readers get. Inline images upload through ImageUpload and insert `![](/media/<id>)` at the cursor.
 */
export function MarkdownEditor({
  id,
  value,
  onChange,
  maxLength,
  invalid,
  describedBy,
  allowImages = true,
  minRows = 14,
  placeholder,
  compact = false,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  maxLength: number;
  invalid?: boolean;
  describedBy?: string;
  allowImages?: boolean;
  minRows?: number;
  placeholder?: string;
  /** Shorter editor and preview, for inline composers. */
  compact?: boolean;
}) {
  const uid = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  const [tab, setTab] = useState<Tab>("write");
  const [preview, setPreview] = useState<{ source: string; html: string } | { source: string; error: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [uploadKey, setUploadKey] = useState(0);

  const showPreview = useCallback(async () => {
    setTab("preview");
    if (preview?.source === value) return;
    setLoading(true);
    const res = await previewMarkdownAction(value);
    setPreview(res.ok ? { source: value, html: res.data } : { source: value, error: res.error });
    setLoading(false);
  }, [preview, value]);

  function insertImage(uploadId: string) {
    const el = ref.current;
    const snippet = `![](/media/${uploadId})`;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const before = value.slice(0, start);
    const after = value.slice(end);
    const lead = before && !before.endsWith("\n") ? "\n\n" : "";
    const trail = after && !after.startsWith("\n") ? "\n\n" : "";
    const next = `${before}${lead}${snippet}${trail}${after}`;
    onChange(next);
    const caret = (before + lead + snippet).length;
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(caret, caret);
    });
  }

  function onTabKey(e: React.KeyboardEvent) {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      if (tab === "write") void showPreview();
      else setTab("write");
    }
  }

  const over = value.length > maxLength;
  const tabClass = (active: boolean) =>
    cn(
      "h-11 border-b-2 px-3 text-sm font-medium transition-colors sm:h-9",
      active ? "border-signal text-ink" : "border-transparent text-ink-3 hover:text-ink",
    );

  return (
    <div className="grid gap-2">
      <div className="flex items-end justify-between border-b border-rule">
        <div role="tablist" aria-label="Editor mode" className="-mb-px flex" onKeyDown={onTabKey}>
          <button
            type="button"
            role="tab"
            id={`${uid}-write`}
            aria-selected={tab === "write"}
            aria-controls={`${uid}-panel`}
            tabIndex={tab === "write" ? 0 : -1}
            data-haptic="selection"
            className={tabClass(tab === "write")}
            onClick={() => setTab("write")}
          >
            Write
          </button>
          <button
            type="button"
            role="tab"
            id={`${uid}-preview`}
            aria-selected={tab === "preview"}
            aria-controls={`${uid}-panel`}
            tabIndex={tab === "preview" ? 0 : -1}
            data-haptic="selection"
            className={tabClass(tab === "preview")}
            onClick={() => void showPreview()}
          >
            Preview
          </button>
        </div>
        <span
          className={cn("pb-2 font-mono text-xs tabular-nums", over ? "text-danger" : "text-ink-3")}
          aria-live="polite"
        >
          {value.length > maxLength * 0.8 ? `${value.length.toLocaleString("en")} / ${maxLength.toLocaleString("en")}` : null}
        </span>
      </div>

      <div role="tabpanel" id={`${uid}-panel`} aria-labelledby={`${uid}-${tab}`}>
        <textarea
          ref={ref}
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          rows={minRows}
          spellCheck
          placeholder={placeholder}
          aria-invalid={invalid || over || undefined}
          aria-describedby={describedBy}
          className={cn(
            "block w-full resize-y rounded-md border border-input bg-card px-3 py-2.5 font-mono text-[14px] leading-relaxed text-ink transition-colors placeholder:text-ink-3 hover:border-ink-3 focus-visible:border-signal focus-visible:ring-2 focus-visible:ring-signal/25 focus-visible:outline-none aria-invalid:border-danger",
            compact ? "min-h-[9rem]" : "min-h-[16rem]",
            tab !== "write" && "hidden",
          )}
        />
        {tab === "preview" ? (
          <div
            className={cn("rounded-md border border-rule px-4 py-3", compact ? "min-h-[9rem]" : "min-h-[16rem]")}
            aria-busy={loading}
            aria-live="polite"
          >
            {loading ? (
              <div className="grid gap-3 pt-1" aria-label="Rendering preview">
                <div className="h-4 w-2/3 animate-pulse rounded-md bg-paper-3" />
                <div className="h-4 w-full animate-pulse rounded-md bg-paper-3" />
                <div className="h-4 w-5/6 animate-pulse rounded-md bg-paper-3" />
              </div>
            ) : preview && "error" in preview ? (
              <p className="text-sm text-danger">{preview.error}</p>
            ) : preview && preview.html ? (
              <Prose html={preview.html} />
            ) : (
              <p className="text-sm text-ink-3">Nothing to preview yet.</p>
            )}
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-[13px] text-ink-3">
        <p>
          Markdown, code, math, <span className="font-mono">@mentions</span>.
        </p>
        {allowImages ? (
          <div className={cn(tab === "preview" && "pointer-events-none opacity-50")}>
            <ImageUpload
              key={uploadKey}
              purpose="inline"
              value={null}
              label="Insert image"
              onChange={(v: { id: string; url: string | null } | null) => {
                if (!v) return;
                insertImage(v.id);
                setUploadKey((k) => k + 1);
              }}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
