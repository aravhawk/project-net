"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeftIcon, SpinnerGapIcon, XIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { KindMark, type EntryKind, type ProjectStatus } from "@/components/entry/kind-mark";
import { ImageUpload } from "@/components/upload/image-upload";
import { cn } from "@/lib/utils";
import type { Link as EntryLink } from "@/lib/db/schema";
import { LIMITS, entryInputSchema, fieldErrors } from "@/lib/entries/validation";
import { createEntryAction } from "@/app/(app)/new/actions";
import { updateEntryAction } from "@/app/(app)/e/actions";
import { KIND_COPY } from "./kinds";
import { LinksEditor } from "./links-editor";
import { MarkdownEditor } from "./markdown-editor";
import { StatusControl } from "./status-control";
import { TagsInput } from "./tags-input";
import { haptic } from "@/lib/haptics";
import { parseSavedDraft, serializeDraft } from "./draft-storage";

export type Draft = {
  spaceId: string;
  parentId: string;
  title: string;
  summary: string;
  projectStatus: ProjectStatus;
  links: EntryLink[];
  tags: string[];
  cover: { id: string; url: string | null } | null;
  body: string;
};

export type ComposerProps = {
  mode: "create" | "edit";
  kind: EntryKind;
  spaces: { id: string; name: string }[];
  /** Projects the member can post updates to (kind update). */
  projects: { id: string; title: string }[];
  /** Existing entry values (edit) or URL-derived defaults (create). */
  initial: Partial<Draft>;
  entryId?: string;
  /** Drafts are kept per member, so a shared browser never shows one member another member's unpublished work. */
  viewerId: string;
  /** Space the update will inherit, shown read-only. */
  inheritedSpaceName?: string | null;
  /** The space was chosen by the link that opened the composer; it wins over a restored draft. */
  spaceFromUrl?: boolean;
  /** The link filled the form in (a finished build): a saved draft must not replace it. */
  prefilled?: boolean;
  /** The finished build the form was filled in from; it is sent with the project so the project and the build belong together. */
  fromRunId?: string;
};

const EMPTY: Draft = {
  spaceId: "",
  parentId: "",
  title: "",
  summary: "",
  projectStatus: "building",
  links: [],
  tags: [],
  cover: null,
  body: "",
};

const draftKey = (viewerId: string, kind: EntryKind, parentId: string) =>
  `pn:draft:v2:${viewerId}:${kind}${kind === "update" && parentId ? `:${parentId}` : ""}`;

function isBlank(d: Draft) {
  return !d.title.trim() && !d.summary.trim() && !d.body.trim() && d.links.length === 0 && d.tags.length === 0 && !d.cover;
}

/** The raw payload for each kind. The server validates again and is the authority. */
function buildPayload(kind: EntryKind, d: Draft) {
  const links = d.links.filter((l) => l.label.trim() || l.url.trim()).map((l) => ({ label: l.label.trim(), url: l.url.trim() }));
  switch (kind) {
    case "project":
      return {
        kind,
        spaceId: d.spaceId,
        title: d.title,
        summary: d.summary,
        projectStatus: d.projectStatus,
        links,
        coverUploadId: d.cover?.id ?? null,
        tags: d.tags,
        body: d.body,
      };
    case "research":
      return { kind, spaceId: d.spaceId, title: d.title, summary: d.summary, links, coverUploadId: d.cover?.id ?? null, tags: d.tags, body: d.body };
    case "ask":
      return { kind, spaceId: d.spaceId, title: d.title, tags: d.tags, body: d.body };
    case "note":
      return { kind, spaceId: d.spaceId, tags: d.tags, body: d.body };
    case "update":
      return { kind, parentId: d.parentId, title: d.title, tags: d.tags, body: d.body };
  }
}

function Group({
  id,
  label,
  optional,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  optional?: boolean;
  hint?: React.ReactNode;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid gap-1.5" role="group" aria-labelledby={`${id}-label`}>
      <div className="flex items-baseline justify-between text-sm font-medium text-ink">
        <span id={`${id}-label`}>{label}</span>
        {optional ? <span className="text-xs font-normal text-ink-3">Optional</span> : null}
      </div>
      {children}
      {hint ? <p className="text-[13px] leading-snug text-ink-3">{hint}</p> : null}
      {error ? (
        <p role="alert" className="text-[13px] leading-snug text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function Count({ n, max }: { n: number; max: number }) {
  return (
    <span className={cn("shrink-0 font-mono text-xs tabular-nums", n > max ? "text-danger" : "text-ink-3")}>
      {n > max * 0.8 ? `${n} / ${max}` : null}
    </span>
  );
}

function withCount(hint: React.ReactNode, n: number, max: number) {
  return (
    <span className="flex items-baseline justify-between gap-3">
      <span>{hint}</span>
      <Count n={n} max={max} />
    </span>
  );
}

export function EntryForm({ mode, kind, spaces, projects, initial, entryId, viewerId, inheritedSpaceName, spaceFromUrl, prefilled, fromRunId }: ComposerProps) {
  const router = useRouter();
  const base = useMemo<Draft>(() => ({ ...EMPTY, ...initial }), [initial]);
  const [draft, setDraft] = useState<Draft>(base);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [restored, setRestored] = useState(false);
  const [saved, setSaved] = useState(false);
  const [ready, setReady] = useState(false);
  const [runId, setRunId] = useState(fromRunId);
  const formRef = useRef<HTMLFormElement>(null);

  const key = draftKey(viewerId, kind, base.parentId);
  const set = useCallback(<K extends keyof Draft>(field: K, value: Draft[K]) => {
    setDraft((d) => ({ ...d, [field]: value }));
    setErrors((e) => {
      if (!(field in e) && !Object.keys(e).some((k) => k.startsWith(`${field}.`))) return e;
      const next = { ...e };
      for (const k of Object.keys(next)) if (k === field || k.startsWith(`${field}.`)) delete next[k];
      return next;
    });
  }, []);

  // Restore a saved draft once, on the client, when composing something new.
  useEffect(() => {
    if (mode === "create" && !prefilled) {
      try {
        const raw = window.localStorage.getItem(key);
        if (raw) {
          const parsed = parseSavedDraft(raw);
          if (parsed.draft && !isBlank({ ...EMPTY, ...parsed.draft })) {
            // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage is only readable after mount
            setDraft({ ...base, ...parsed.draft, parentId: base.parentId || parsed.draft.parentId || "", spaceId: spaceFromUrl ? base.spaceId : (parsed.draft.spaceId ?? base.spaceId) });
            setRestored(true);
            setRunId(parsed.runId);
          }
        }
      } catch {
        window.localStorage.removeItem(key);
      }
    }
    setReady(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Autosave per kind (per project for updates).
  useEffect(() => {
    if (!ready || mode !== "create") return;
    const t = window.setTimeout(() => {
      try {
        if (isBlank(draft)) window.localStorage.removeItem(key);
        else {
          window.localStorage.setItem(key, serializeDraft(draft, runId, Date.now()));
          setSaved(true);
        }
      } catch {
        /* storage unavailable; drafts are best effort */
      }
    }, 600);
    return () => window.clearTimeout(t);
  }, [draft, key, mode, ready, runId]);

  function discardDraft() {
    try {
      window.localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
    setDraft(base);
    setRunId(fromRunId);
    setRestored(false);
    setSaved(false);
    setErrors({});
  }

  function focusFirstError(map: Record<string, string>) {
    const els = Object.keys(map)
      .map((k) => document.getElementById(`f-${k.replaceAll(".", "-")}`))
      .filter((el): el is HTMLElement => Boolean(el))
      .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    const target = els[0];
    if (target) {
      target.scrollIntoView({ block: "center", behavior: "smooth" });
      target.focus({ preventScroll: true });
    }
  }

  async function submit() {
    if (pending) return;
    setFormError(null);
    const payload = buildPayload(kind, draft);
    const checked = entryInputSchema.safeParse(payload);
    if (!checked.success) {
      const map = fieldErrors(checked.error);
      haptic("error");
      setErrors(map);
      setFormError(Object.keys(map).some((k) => document.getElementById(`f-${k.replaceAll(".", "-")}`)) ? null : Object.values(map)[0]);
      focusFirstError(map);
      return;
    }
    setPending(true);
    try {
      const res = mode === "edit" && entryId ? await updateEntryAction(entryId, payload) : await createEntryAction(kind === "project" && runId ? { ...payload, agentRunId: runId } : payload);
      if (!res.ok) {
        haptic("error");
        const fields = (res as { fields?: Record<string, string> }).fields;
        if (fields) {
          setErrors(fields);
          focusFirstError(fields);
          if (!Object.keys(fields).some((k) => document.getElementById(`f-${k.replaceAll(".", "-")}`))) setFormError(res.error);
        } else setFormError(res.error);
        setPending(false);
        return;
      }
      if (mode === "create") {
        try {
          window.localStorage.removeItem(key);
        } catch {
          /* ignore */
        }
      }
      haptic("success");
      toast.success(mode === "edit" ? "Changes saved" : "Published");
      router.push(`/e/${res.data.id}`);
      router.refresh();
    } catch {
      haptic("error");
      setFormError("Something went wrong. Your draft is still here. Try again.");
      setPending(false);
    }
  }

  const err = (k: string) => errors[k];
  const copy = KIND_COPY[kind];
  const publishLabel = mode === "edit" ? "Save changes" : kind === "update" ? "Post update" : "Publish";
  const closeHref = mode === "edit" && entryId ? `/e/${entryId}` : "/home";
  const bodyMax = kind === "note" ? LIMITS.note : LIMITS.body;
  const parentTitle = projects.find((p) => p.id === draft.parentId)?.title;

  const spaceField =
    kind === "update" ? null : (
      <Field label="Space" htmlFor="f-spaceId" error={err("spaceId")}>
        <Select
          id="f-spaceId"
          value={draft.spaceId}
          onChange={(e) => set("spaceId", e.target.value)}
          aria-invalid={err("spaceId") ? true : undefined}
          aria-describedby={err("spaceId") ? "f-spaceId-error" : undefined}
        >
          <option value="" disabled>
            Choose a space
          </option>
          {spaces.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
      </Field>
    );

  const titleField = (opts: { max: number; label?: string; optional?: boolean; hint?: string }) => (
    <Field
      label={<span className="sr-only">{opts.label ?? "Title"}</span>}
      htmlFor="f-title"
      hint={withCount(opts.hint ?? "", draft.title.length, opts.max)}
      error={err("title")}
    >
      <Input
        id="f-title"
        value={draft.title}
        onChange={(e) => set("title", e.target.value)}
        autoComplete="off"
        aria-invalid={err("title") ? true : undefined}
        aria-describedby={err("title") ? "f-title-error" : "f-title-hint"}
        placeholder={opts.optional ? "Untitled update" : "Title"}
        className="type-display h-auto rounded-none border-0 border-b border-rule bg-transparent px-0 py-2 text-[1.75rem] leading-tight shadow-none placeholder:text-ink-3/70 hover:border-rule-strong focus-visible:border-signal focus-visible:ring-0 md:text-[2.125rem]"
      />
    </Field>
  );

  const tagsField = (optional: boolean) => (
    <Field label="Tags" htmlFor="f-tags" optional={optional} error={err("tags")}>
      <TagsInput id="f-tags" value={draft.tags} onChange={(t) => set("tags", t)} invalid={Boolean(err("tags"))} describedBy={err("tags") ? "f-tags-error" : undefined} />
    </Field>
  );

  const bodyField = (opts: { label: string; optional?: boolean; rows?: number; placeholder?: string; images?: boolean }) => (
    <Field label={opts.label} htmlFor="f-body" optional={opts.optional} error={err("body")}>
      <MarkdownEditor
        id="f-body"
        value={draft.body}
        onChange={(v) => set("body", v)}
        maxLength={bodyMax}
        invalid={Boolean(err("body"))}
        describedBy={err("body") ? "f-body-error" : undefined}
        allowImages={opts.images ?? true}
        minRows={opts.rows}
        placeholder={opts.placeholder}
      />
    </Field>
  );

  const coverField = (
    <Group id="f-cover" label="Cover image" optional error={err("coverUploadId")}>
      <ImageUpload purpose="cover" value={draft.cover} onChange={(v: { id: string; url: string | null } | null) => set("cover", v)} label="Cover image" />
    </Group>
  );

  return (
    <div data-composer className="fixed inset-0 z-50 flex scroll-pb-28 flex-col overflow-y-auto bg-paper md:static md:z-auto md:block md:overflow-visible">
      {/* Mobile top bar: the composer is full screen below md. */}
      <div className="sticky top-0 z-10 flex h-14 shrink-0 items-center justify-between border-b border-rule bg-paper/95 px-2 backdrop-blur-md md:hidden">
        <Button asChild variant="ghost" size="icon-lg">
          <Link href={closeHref} aria-label={mode === "edit" ? "Close editor" : "Close composer. Your draft is kept."}>
            <XIcon />
          </Link>
        </Button>
        <KindMark kind={kind} />
        <span className="w-11" aria-hidden />
      </div>

      <div className="mx-auto flex w-full max-w-[71.5rem] flex-1 flex-col md:block xl:pr-6">
      <form
        ref={formRef}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          if (e.metaKey || e.ctrlKey) {
            e.preventDefault();
            void submit();
          } else if ((e.target as HTMLElement).tagName === "INPUT") {
            // Plain Enter in a text field must never publish by accident.
            e.preventDefault();
          }
        }}
        className="flex w-full max-w-[44rem] flex-1 flex-col"
      >
        <div className="grid gap-7 px-4 pt-5 pb-8 sm:px-6 md:pt-10">
          <header className="grid gap-3">
            {mode === "create" ? (
              <Link href="/new" className="hidden w-fit items-center gap-1.5 text-[13px] text-ink-3 hover:text-ink md:inline-flex">
                <ArrowLeftIcon className="size-3.5" /> All types
              </Link>
            ) : (
              <Link href={`/e/${entryId}`} className="hidden w-fit items-center gap-1.5 text-[13px] text-ink-3 hover:text-ink md:inline-flex">
                <ArrowLeftIcon className="size-3.5" /> Back to entry
              </Link>
            )}
            <div className="grid gap-2">
              <KindMark kind={kind} className="hidden md:inline-flex" />
              <h1 className="type-display text-[2rem] leading-[1.1] text-ink md:text-[2.5rem]">
                {mode === "edit" ? `Edit ${copy.title.toLowerCase()}` : copy.heading}
              </h1>
              <p className="max-w-[56ch] text-[15px] leading-relaxed text-ink-2">{copy.when}</p>
            </div>
          </header>

          {restored ? (
            <div role="status" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-y border-rule py-2.5 text-[13px] text-ink-2">
              <span>Restored the draft you were working on.</span>
              <button type="button" onClick={discardDraft} className="font-medium text-signal underline-offset-4 hover:underline">
                Discard draft
              </button>
            </div>
          ) : null}

          {formError ? (
            <p role="alert" className="rounded-md bg-danger-wash px-3 py-2.5 text-sm text-danger">
              {formError}
            </p>
          ) : null}

          {kind === "project" ? (
            <>
              {titleField({ max: LIMITS.title })}
              <Field label="Summary" htmlFor="f-summary" hint={withCount("One or two lines.", draft.summary.length, LIMITS.projectSummary)} error={err("summary")}>
                <Textarea
                  id="f-summary"
                  value={draft.summary}
                  onChange={(e) => set("summary", e.target.value)}
                  rows={3}
                  aria-invalid={err("summary") ? true : undefined}
                  aria-describedby={err("summary") ? "f-summary-error" : "f-summary-hint"}
                />
              </Field>
              <Group id="f-projectStatus" label="Status" error={err("projectStatus")}>
                <StatusControl name="projectStatus" value={draft.projectStatus} onChange={(s) => set("projectStatus", s)} labelledBy="f-projectStatus-label" />
              </Group>
              {spaceField}
              {coverField}
              <Group id="f-links" label="Links" optional hint="Repository, demo, site.">
                <LinksEditor idPrefix="f-links" value={draft.links} onChange={(l) => set("links", l)} errors={errors} />
                {err("links") ? (
                  <p role="alert" className="text-[13px] text-danger">
                    {err("links")}
                  </p>
                ) : null}
              </Group>
              {bodyField({ label: "Description", optional: true, placeholder: "What it is, why you are making it, where it stands." })}
              {tagsField(true)}
            </>
          ) : null}

          {kind === "research" ? (
            <>
              {titleField({ max: LIMITS.longTitle })}
              <Field label="Abstract" htmlFor="f-summary" hint={withCount("", draft.summary.length, LIMITS.abstract)} error={err("summary")}>
                <Textarea
                  id="f-summary"
                  value={draft.summary}
                  onChange={(e) => set("summary", e.target.value)}
                  rows={6}
                  aria-invalid={err("summary") ? true : undefined}
                  aria-describedby={err("summary") ? "f-summary-error" : "f-summary-hint"}
                />
              </Field>
              {spaceField}
              <Group id="f-links" label="Sources" optional>
                <LinksEditor idPrefix="f-links" value={draft.links} onChange={(l) => set("links", l)} errors={errors} quickAdd={["DOI", "arXiv", "PDF"]} />
              </Group>
              {coverField}
              {bodyField({ label: "Write-up", optional: true, placeholder: "Methods, results, notes. Math with $…$ works." })}
              {tagsField(true)}
            </>
          ) : null}

          {kind === "ask" ? (
            <>
              {titleField({ max: LIMITS.longTitle })}
              {spaceField}
              {bodyField({ label: "Details", rows: 12, placeholder: "What you tried, what you expected, what happened." })}
              {tagsField(true)}
            </>
          ) : null}

          {kind === "note" ? (
            <>
              {bodyField({ label: "Note", rows: 6, images: false, placeholder: "One thought, tied to your work." })}
              {spaceField}
              {tagsField(false)}
            </>
          ) : null}

          {kind === "update" ? (
            <>
              <Field label="Project" htmlFor="f-parentId" error={err("parentId")} hint={inheritedSpaceName ? `This update appears in ${inheritedSpaceName}.` : "The update appears in the project’s space."}>
                {mode === "edit" || (base.parentId && projects.some((p) => p.id === base.parentId)) ? (
                  <Input id="f-parentId" readOnly value={parentTitle ?? "Project"} className="bg-paper-2" />
                ) : (
                  <Select
                    id="f-parentId"
                    value={draft.parentId}
                    onChange={(e) => set("parentId", e.target.value)}
                    aria-invalid={err("parentId") ? true : undefined}
                  >
                    <option value="" disabled>
                      Choose a project
                    </option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              {titleField({ max: LIMITS.title, label: "Title", optional: true, hint: "" })}
              {bodyField({ label: "What changed", rows: 12, placeholder: "What you did, what you learned, what is next." })}
              {tagsField(true)}
            </>
          ) : null}
        </div>

        {/* Sticky publish bar. On mobile it is the bottom edge of the full screen composer. */}
        <div className="sticky bottom-0 mt-auto border-t border-rule bg-paper/95 backdrop-blur-md pb-[env(safe-area-inset-bottom)]">
          <div className="flex items-center justify-between gap-3 px-4 py-3 sm:px-6">
            <p className="min-w-0 truncate font-mono text-xs text-ink-3" aria-live="polite">
              {mode === "create" && saved ? "Draft saved on this device" : <span className="hidden sm:inline">Cmd or Ctrl + Enter to {publishLabel.toLowerCase()}</span>}
            </p>
            <div className="flex shrink-0 items-center gap-2">
              <Button asChild variant="ghost" size="lg" className="hidden sm:inline-flex">
                <Link href={closeHref}>Cancel</Link>
              </Button>
              <Button type="submit" variant="signal" size="lg" disabled={pending} className="min-w-32">
                {pending ? (
                  <>
                    <SpinnerGapIcon className="animate-spin motion-reduce:animate-none" aria-hidden /> {mode === "edit" ? "Saving" : "Publishing"}
                  </>
                ) : (
                  publishLabel
                )}
              </Button>
            </div>
          </div>
        </div>
      </form>
      </div>
    </div>
  );
}
