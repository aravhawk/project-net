"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PlusIcon, SpinnerGapIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { LIMITS } from "@/lib/entries/validation";
import { createEntryAction } from "@/app/(app)/new/actions";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { MarkdownEditor } from "@/components/composer/markdown-editor";
import { haptic } from "@/lib/haptics";

/**
 * Compact composer for a project's owner and collaborators, on the project page. Renders the "Post update" trigger
 * and, when open, a full width panel (it is meant to sit inside a flex-wrap header, so the panel wraps below the
 * heading). The full composer stays at /new?project=.
 */
export function InlineUpdate({ projectId }: { projectId: string }) {
  const uid = useId();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);

  const clear = (key: string) =>
    setErrors((e) => {
      if (!(key in e)) return e;
      const next = { ...e };
      delete next[key];
      return next;
    });

  async function publish(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    if (!body.trim()) {
      haptic("error");
      setErrors({ body: "Write something here." });
      return;
    }
    setPending(true);
    setErrors({});
    const res = await createEntryAction({ kind: "update", parentId: projectId, title, tags: [], body });
    setPending(false);
    if (!res.ok) {
      haptic("error");
      setErrors("fields" in res ? res.fields : { form: res.error });
      return;
    }
    setTitle("");
    setBody("");
    setOpen(false);
    haptic("success");
    toast.success("Update published");
    router.refresh();
  }

  const panel = `${uid}-panel`;
  return (
    <>
      <Button type="button" variant="outline" size="sm" aria-expanded={open} aria-controls={panel} onClick={() => setOpen((o) => !o)}>
        <PlusIcon /> Post update
      </Button>
      {open ? (
        <form id={panel} onSubmit={publish} noValidate className="mt-1 grid basis-full gap-4 border-y border-rule py-5">
          <Field
            label="Title"
            optional
            htmlFor={`${uid}-title`}
            error={errors.title}
            hint={
              <span className="flex justify-between gap-3">
                <span>A short heading is enough. Leave it empty for a quick note.</span>
                <span className="font-mono text-xs tabular-nums">
                  {title.length} / {LIMITS.title}
                </span>
              </span>
            }
          >
            <Input
              id={`${uid}-title`}
              value={title}
              maxLength={LIMITS.title}
              autoComplete="off"
              aria-invalid={errors.title ? true : undefined}
              onChange={(e) => {
                setTitle(e.target.value);
                clear("title");
              }}
            />
          </Field>
          <div className="grid gap-1.5">
            <label htmlFor={`${uid}-body`} className="text-sm font-medium text-ink">
              Update
            </label>
            <MarkdownEditor
              id={`${uid}-body`}
              value={body}
              onChange={(v) => {
                setBody(v);
                clear("body");
              }}
              maxLength={LIMITS.body}
              invalid={Boolean(errors.body)}
              describedBy={errors.body ? `${uid}-body-error` : undefined}
              allowImages={false}
              compact
              minRows={6}
              placeholder="What changed since the last update?"
            />
            {errors.body ? (
              <p id={`${uid}-body-error`} role="alert" className="text-[13px] text-danger">
                {errors.body}
              </p>
            ) : null}
          </div>
          {errors.form || errors.parentId ? (
            <p role="alert" className="text-[13px] text-danger">
              {errors.form ?? errors.parentId}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <Link href={`/new?project=${projectId}`} className="text-[13px] text-ink-3 underline-offset-4 hover:text-ink hover:underline">
              Open the full composer for images and tags
            </Link>
            <div className="flex items-center gap-2">
              <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={pending}>
                Close
              </Button>
              <Button type="submit" variant="signal" disabled={pending}>
                {pending ? <SpinnerGapIcon className="animate-spin motion-reduce:animate-none" aria-hidden /> : null}
                {pending ? "Publishing" : "Publish"}
              </Button>
            </div>
          </div>
        </form>
      ) : null}
    </>
  );
}
