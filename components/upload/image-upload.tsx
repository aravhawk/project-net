"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ClockIcon, ImageIcon, SpinnerGapIcon, UploadSimpleIcon, WarningIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { mediaUrl } from "@/lib/media";
import { cn } from "@/lib/utils";
import { haptic } from "@/lib/haptics";

type Purpose = "avatar" | "cover" | "inline";
type Value = { id: string; url: string | null };
type Outcome = "approved" | "held" | "pending" | "rejected";

/** Mirrors MAX_UPLOAD_BYTES in lib/uploads/image.ts (that module imports sharp, so it can't be used here). */
const MAX_BYTES = 4 * 1024 * 1024;
const ACCEPT = "image/jpeg,image/png,image/webp,image/gif,image/avif";
const ACCEPTED = new Set(ACCEPT.split(","));

const HELD_COPY = "Under review. Only you can see it until a moderator approves it.";
const PENDING_COPY = "Still being checked. Only you can see it until the check finishes.";
const REJECTED_COPY = "This image can’t be used.";

type Phase =
  | { kind: "idle" }
  | { kind: "uploading"; preview: string }
  | { kind: "rejected" }
  | { kind: "error"; message: string };

/** How often, and how many times, a still-pending upload is checked again while the picker stays mounted. */
const POLL_MS = 6000;
const POLL_MAX = 20;

/**
 * Image picker for avatars, covers and inline images. Drop, paste, click or press Enter on the target.
 * The server decides the outcome: approved and pending/held images come back with a url (visible to the owner),
 * rejected images do not and are never passed to onChange. Whenever a value is present (including after a remount or
 * a reload) the real status is fetched from GET /api/uploads/<id>, so a held or pending image keeps its note.
 * Contract: docs/architecture.md (Uploads and media).
 */
export function ImageUpload({
  purpose,
  value,
  onChange,
  label,
  className,
}: {
  purpose: Purpose;
  value: Value | null;
  onChange: (v: Value | null) => void;
  label?: string;
  className?: string;
}) {
  const uid = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const previewRef = useRef<string | null>(null);
  const dragDepth = useRef(0);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [dragging, setDragging] = useState(false);
  /** The server's latest word on the current value. Terminal once approved. */
  const [remote, setRemote] = useState<{ id: string; status: Outcome } | null>(null);
  const [rechecking, setRechecking] = useState(false);
  const remoteRef = useRef(remote);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    remoteRef.current = remote;
    onChangeRef.current = onChange;
  });

  const inline = purpose === "inline";
  const uploading = phase.kind === "uploading";
  const valueId = value?.id ?? null;
  const status = remote && remote.id === valueId ? remote.status : null;
  const heldNote = status === "held" || status === "pending" ? status : null;

  // Persist the true state across remounts: ask the server what became of this upload, and keep asking while it is pending.
  useEffect(() => {
    if (!valueId) return;
    if (remoteRef.current?.id === valueId && remoteRef.current.status === "approved") return;
    let cancelled = false;
    let timer: number | undefined;
    let tries = 0;
    const check = async () => {
      try {
        const res = await fetch(`/api/uploads/${valueId}`, { cache: "no-store" });
        if (cancelled || !res.ok) return; // not ours or unavailable: say nothing rather than guess
        const data = (await res.json().catch(() => null)) as { status?: Outcome } | null;
        if (cancelled || !data?.status) return;
        setRemote({ id: valueId, status: data.status });
        if (data.status === "rejected") {
          setPhase({ kind: "rejected" });
          onChangeRef.current(null);
        } else if (data.status === "pending" && tries++ < POLL_MAX) {
          timer = window.setTimeout(check, POLL_MS);
        }
      } catch {
        /* offline: the note will update on the next mount */
      }
    };
    void check();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [valueId]);

  async function recheck() {
    if (!valueId || rechecking) return;
    setRechecking(true);
    try {
      const res = await fetch(`/api/uploads/${valueId}`, { method: "POST" });
      const data = (await res.json().catch(() => null)) as { status?: Outcome } | null;
      if (res.ok && data?.status) {
        setRemote({ id: valueId, status: data.status });
        if (data.status === "rejected") {
          setPhase({ kind: "rejected" });
          onChange(null);
        }
      }
    } finally {
      setRechecking(false);
    }
  }

  const releasePreview = useCallback(() => {
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    previewRef.current = null;
  }, []);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    },
    [],
  );

  const upload = useCallback(
    async (file: File) => {
      if (uploading) return;
      if (!ACCEPTED.has(file.type)) {
        haptic("error");
        setPhase({ kind: "error", message: "Use a JPEG, PNG, WebP, GIF or AVIF image." });
        return;
      }
      if (file.size > MAX_BYTES) {
        haptic("error");
        setPhase({ kind: "error", message: "That image is larger than 4 MB. Choose a smaller one." });
        return;
      }
      releasePreview();
      const preview = URL.createObjectURL(file);
      previewRef.current = preview;
      setPhase({ kind: "uploading", preview });

      const controller = new AbortController();
      abortRef.current = controller;
      const body = new FormData();
      body.append("file", file);
      body.append("purpose", purpose);
      try {
        const res = await fetch("/api/uploads", { method: "POST", body, signal: controller.signal });
        const data = (await res.json().catch(() => null)) as { id?: string; status?: Outcome; url?: string | null; error?: string } | null;
        releasePreview();
        if (!res.ok || !data?.id || !data.status) {
          haptic("error");
          setPhase({ kind: "error", message: data?.error ?? "We couldn’t upload that image. Try again." });
          return;
        }
        if (data.status === "rejected") {
          haptic("error");
          setPhase({ kind: "rejected" });
          return;
        }
        onChange({ id: data.id, url: data.url ?? null });
        haptic("success");
        if (data.status === "approved") {
          setPhase({ kind: "idle" });
          setRemote({ id: data.id, status: "approved" });
        } else {
          setPhase({ kind: "idle" });
          setRemote({ id: data.id, status: data.status });
          // Inline pickers reset after each insert, so the note would vanish with them. Say it once, here.
          if (inline) toast.message("Image added", { description: data.status === "held" ? HELD_COPY : PENDING_COPY });
        }
      } catch (err) {
        releasePreview();
        if ((err as { name?: string })?.name === "AbortError") return;
        haptic("error");
        setPhase({ kind: "error", message: "We couldn’t reach the server. Check your connection and try again." });
      }
    },
    [inline, onChange, purpose, releasePreview, uploading],
  );

  function pick(files: FileList | File[] | null | undefined) {
    const file = files?.[0];
    if (file) void upload(file);
  }

  function open() {
    if (!uploading) inputRef.current?.click();
  }

  function remove() {
    abortRef.current?.abort();
    releasePreview();
    setPhase({ kind: "idle" });
    onChange(null);
  }

  const fileInput = (
    <input
      ref={inputRef}
      id={`${uid}-file`}
      type="file"
      accept={ACCEPT}
      className="sr-only"
      tabIndex={-1}
      aria-hidden
      onChange={(e) => {
        pick(e.target.files);
        e.target.value = ""; // allow choosing the same file again after an error
      }}
    />
  );

  const live = (
    <p aria-live="polite" className="sr-only">
      {uploading ? "Uploading image" : phase.kind === "error" ? phase.message : phase.kind === "rejected" ? REJECTED_COPY : heldNote === "held" ? HELD_COPY : heldNote === "pending" ? PENDING_COPY : ""}
    </p>
  );

  function onDragEnter(e: React.DragEvent) {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  }
  function onDragOver(e: React.DragEvent) {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }
  function onDragLeave() {
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  }
  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    pick(e.dataTransfer.files);
  }
  function onPaste(e: React.ClipboardEvent) {
    const file = Array.from(e.clipboardData.files).find((f) => f.type.startsWith("image/"));
    if (file) {
      e.preventDefault();
      void upload(file);
    }
  }
  const dropProps = { onDragEnter, onDragOver, onDragLeave, onDrop, onPaste };

  const problem =
    phase.kind === "error" ? (
      <p role="alert" className="flex items-start gap-1.5 text-[13px] leading-snug text-danger">
        <WarningIcon className="mt-px size-3.5 shrink-0" aria-hidden />
        <span>{phase.message}</span>
      </p>
    ) : phase.kind === "rejected" ? (
      <p role="alert" className="flex items-start gap-1.5 text-[13px] leading-snug text-danger">
        <WarningIcon className="mt-px size-3.5 shrink-0" aria-hidden />
        <span>{REJECTED_COPY}</span>
      </p>
    ) : null;

  const note =
    heldNote === "held" || heldNote === "pending" ? (
      <p className="flex items-start gap-1.5 text-[13px] leading-snug text-ink-2">
        <ClockIcon className="mt-px size-3.5 shrink-0 text-ink-3" aria-hidden />
        <span>
          {heldNote === "held" ? HELD_COPY : PENDING_COPY}
          {heldNote === "pending" ? (
            <>
              {" "}
              <button
                type="button"
                onClick={recheck}
                disabled={rechecking}
                className="text-signal underline underline-offset-2 hover:no-underline disabled:opacity-60"
              >
                {rechecking ? "Checking" : "Check again"}
              </button>
            </>
          ) : null}
        </span>
      </p>
    ) : null;

  // ---------------------------------------------------------------- inline: one compact button
  if (inline) {
    return (
      <div className={cn("grid justify-items-start gap-1.5", className)} {...dropProps}>
        {fileInput}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={open}
          disabled={uploading}
          aria-describedby={problem ? `${uid}-msg` : undefined}
          className={cn(dragging && "bg-signal-wash text-signal")}
        >
          {uploading ? (
            <SpinnerGapIcon className="animate-spin motion-reduce:animate-none" aria-hidden />
          ) : (
            <ImageIcon aria-hidden />
          )}
          {uploading ? "Uploading" : (label ?? "Add image")}
        </Button>
        <div id={`${uid}-msg`}>{problem}</div>
        {live}
      </div>
    );
  }

  // ---------------------------------------------------------------- avatar stamp / cover frame
  // A held or pending image has no public url, but its owner can always see it: fall back to the thumbnail.
  const shown = uploading ? phase.preview : phase.kind === "rejected" ? null : (value?.url ?? (heldNote ? mediaUrl(valueId, "thumb") : null));
  const hasImage = Boolean(shown);
  const frame =
    purpose === "avatar" ? "size-28 sm:size-32" : hasImage ? "aspect-video w-full max-w-[28rem]" : "h-24 w-full max-w-[28rem]";
  const empty = !hasImage;

  return (
    <div className={cn("grid gap-2.5", className)} {...dropProps}>
      {fileInput}
      <button
        type="button"
        onClick={open}
        disabled={uploading}
        aria-label={label ? `${label}: ${hasImage ? "replace image" : "choose image"}` : hasImage ? "Replace image" : "Choose image"}
        aria-describedby={`${uid}-hint`}
        className={cn(
          "group relative grid place-items-center overflow-hidden rounded-md outline-none transition-colors",
          "focus-visible:ring-2 focus-visible:ring-signal focus-visible:ring-offset-2 focus-visible:ring-offset-paper",
          frame,
          empty
            ? cn(
                "border border-dashed bg-paper-2/50 text-ink-2 hover:border-ink-3 hover:bg-paper-2",
                dragging ? "border-signal bg-signal-wash text-signal" : "border-rule-strong",
              )
            : cn("bg-paper-3 outline-1 -outline-offset-1 outline-ink/10", dragging && "ring-2 ring-signal"),
        )}
      >
        {shown ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={shown}
            alt=""
            className={cn("size-full object-cover transition-opacity", uploading && "opacity-50")}
            draggable={false}
          />
        ) : (
          <span className={cn("items-center gap-2 px-3 text-center", purpose === "cover" ? "flex" : "grid justify-items-center gap-1.5")}>
            <UploadSimpleIcon className="size-5" aria-hidden />
            <span className="text-[13px] font-medium leading-tight text-ink">{dragging ? "Drop to upload" : "Choose image"}</span>
          </span>
        )}
        {uploading ? (
          <span className="absolute inset-0 grid place-items-center bg-paper/40">
            <span className="inline-flex items-center gap-2 rounded-md bg-paper px-2.5 py-1.5 text-[13px] text-ink shadow-paper">
              <SpinnerGapIcon className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
              Uploading
            </span>
          </span>
        ) : null}
        {hasImage && !uploading ? (
          <span
            aria-hidden
            className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-ink/55 to-transparent px-2 pt-6 pb-1.5 text-center text-xs text-paper opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
          >
            Replace
          </span>
        ) : null}
      </button>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {hasImage && !uploading ? (
          <>
            <Button type="button" variant="outline" size="sm" onClick={open}>
              Replace
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={remove}>
              Remove
            </Button>
          </>
        ) : null}
        {phase.kind === "rejected" || phase.kind === "error" ? (
          <Button type="button" variant="outline" size="sm" onClick={open}>
            Try again
          </Button>
        ) : null}
        {empty && !problem ? (
          <p id={`${uid}-hint`} className="text-[13px] leading-snug text-ink-3">
            Up to 4 MB. Drop or paste works too.
          </p>
        ) : (
          <span id={`${uid}-hint`} className="sr-only">
            JPEG, PNG, WebP, GIF or AVIF, up to 4 MB.
          </span>
        )}
      </div>
      {problem}
      {note}
      {live}
    </div>
  );
}
