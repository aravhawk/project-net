"use client";

import { useRef, useState, useTransition } from "react";
import { ArrowBendDownRightIcon, CheckCircleIcon, EyeSlashIcon, SpinnerGapIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { Avatar } from "@/components/member/avatar";
import { MemberName } from "@/components/member/member-name";
import { Prose } from "@/components/entry/prose";
import { Button } from "@/components/ui/button";
import { FlagButton } from "@/components/moderation/flag-button";
import { cn } from "@/lib/utils";
import { longDate, shortTime } from "@/lib/format";
import { COMMENT_EDIT_WINDOW_MS, LIMITS, MAX_COMMENT_DEPTH } from "@/lib/entries/validation";
import type { CommentNode } from "@/lib/entries/detail";
import {
  acceptAnswerAction,
  createCommentAction,
  deleteCommentAction,
  editCommentAction,
} from "@/app/(app)/e/actions";

type Submit = (body: string) => Promise<{ ok: true } | { ok: false; error: string }>;

const linkBtn =
  "inline-flex h-10 items-center gap-1 rounded-md px-2.5 text-[13px] text-ink-3 transition-colors hover:bg-paper-2 hover:text-ink disabled:opacity-50 sm:h-8 sm:px-2";

/** Plain markdown comment box used for new comments, replies and edits. Cmd or Ctrl + Enter submits. */
function CommentForm({
  id,
  label,
  initial = "",
  submitLabel,
  autoFocus = false,
  note,
  onSubmit,
  onCancel,
}: {
  id: string;
  label: string;
  initial?: string;
  submitLabel: string;
  autoFocus?: boolean;
  /** Extra line under the box, such as how long a comment stays editable. */
  note?: string;
  onSubmit: Submit;
  onCancel?: () => void;
}) {
  const [body, setBody] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const over = body.length > LIMITS.comment;

  async function submit() {
    if (pending) return;
    if (!body.trim()) {
      setError("Write something first.");
      ref.current?.focus();
      return;
    }
    if (over) {
      setError(`Comments can be up to ${LIMITS.comment.toLocaleString("en")} characters.`);
      return;
    }
    setPending(true);
    setError(null);
    const res = await onSubmit(body);
    setPending(false);
    if (!res.ok) setError(res.error);
    else setBody("");
  }

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      className="grid gap-2"
    >
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {label}
      </label>
      <textarea
        ref={ref}
        id={id}
        value={body}
        autoFocus={autoFocus}
        rows={3}
        onChange={(e) => {
          setBody(e.target.value);
          if (error) setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void submit();
          }
        }}
        aria-invalid={error || over ? true : undefined}
        aria-describedby={`${id}-hint`}
        className="block min-h-24 w-full resize-y rounded-md border border-input bg-card px-3 py-2.5 text-[15px] leading-relaxed text-ink transition-colors placeholder:text-ink-3 hover:border-ink-3 focus-visible:border-signal focus-visible:ring-2 focus-visible:ring-signal/25 focus-visible:outline-none aria-invalid:border-danger"
      />
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p id={`${id}-hint`} className="text-[13px] text-ink-3">
          Markdown works. Mention people with <span className="font-mono">@handle</span>.
          {note ? <span className="block sm:inline"> {note}</span> : null}
          {body.length > LIMITS.comment * 0.8 ? (
            <span className={cn("ml-2 font-mono text-xs tabular-nums", over && "text-danger")}>
              {body.length.toLocaleString("en")} / {LIMITS.comment.toLocaleString("en")}
            </span>
          ) : null}
        </p>
        <div className="flex items-center gap-2">
          {onCancel ? (
            <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={pending}>
              Cancel
            </Button>
          ) : null}
          <Button type="submit" variant={onCancel ? "default" : "signal"} size="sm" disabled={pending}>
            {pending ? <SpinnerGapIcon className="animate-spin motion-reduce:animate-none" aria-hidden /> : null}
            {submitLabel}
          </Button>
        </div>
      </div>
      {error ? (
        <p role="alert" className="text-[13px] text-danger">
          {error}
        </p>
      ) : null}
    </form>
  );
}

/** "You can edit this for about 9 more minutes." Comments stay editable for 15 minutes after posting. */
function editWindowNote(createdAt: string) {
  const left = new Date(createdAt).getTime() + COMMENT_EDIT_WINDOW_MS - Date.now();
  if (left <= 0) return "The 15 minute edit window has closed.";
  const minutes = Math.max(1, Math.ceil(left / 60_000));
  return `You can edit this for about ${minutes} more ${minutes === 1 ? "minute" : "minutes"}.`;
}

type Ctx = {
  entryId: string;
  isAsk: boolean;
  viewerIsEntryAuthor: boolean;
  viewerId: string;
  acceptedId: string | null;
};

function CommentItem({ node, ctx }: { node: CommentNode; ctx: Ctx }) {
  const [mode, setMode] = useState<"view" | "reply" | "edit">("view");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pending, start] = useTransition();
  const accepted = ctx.acceptedId === node.id;
  const mine = node.author?.id === ctx.viewerId;
  const canReply = node.state === "ok" && node.depth < MAX_COMMENT_DEPTH;

  const submitReply: Submit = async (body) => {
    const res = await createCommentAction(ctx.entryId, node.id, body);
    if (res.ok) setMode("view");
    return res.ok ? { ok: true } : { ok: false, error: res.error };
  };
  const submitEdit: Submit = async (body) => {
    const res = await editCommentAction(ctx.entryId, node.id, body);
    if (res.ok) setMode("view");
    return res.ok ? { ok: true } : { ok: false, error: res.error };
  };

  let content: React.ReactNode;
  if (node.state === "deleted" || node.state === "unavailable") {
    content = <p className="py-1 text-[13px] text-ink-3">{node.state === "deleted" ? "This comment was deleted." : "This comment is not available."}</p>;
  } else if (node.state === "hidden" && !node.bodyHtml) {
    content = (
      <p className="inline-flex items-center gap-1.5 py-1 text-[13px] text-ink-3">
        <EyeSlashIcon className="size-3.5" /> Hidden pending review.
      </p>
    );
  } else if (mode === "edit" && node.bodyMd !== null) {
    content = (
      <CommentForm
        id={`edit-${node.id}`}
        label="Edit comment"
        initial={node.bodyMd}
        submitLabel="Save"
        autoFocus
        note={editWindowNote(node.createdAt)}
        onSubmit={submitEdit}
        onCancel={() => setMode("view")}
      />
    );
  } else {
    const body = <Prose html={node.bodyHtml} className="text-[15px] leading-relaxed" />;
    content =
      node.state === "hidden" ? (
        <details className="group">
          <summary className="inline-flex cursor-pointer items-center gap-1.5 py-1 text-[13px] text-ink-3 hover:text-ink">
            <EyeSlashIcon className="size-3.5" /> Hidden pending review. Show comment
          </summary>
          <div className="pt-2">{body}</div>
        </details>
      ) : (
        body
      );
  }

  return (
    <li id={`c-${node.id}`} className="scroll-mt-24">
      <article className="-mx-2 grid gap-1.5 rounded-md px-2 py-3.5 [li:target>&]:bg-signal-wash/60">
        {node.author ? (
          <header className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px]">
            <Avatar name={node.author.legalName} src={node.author.avatarUrl} size={24} />
            <MemberName member={node.author} className="min-w-0 max-sm:-my-2.5 max-sm:py-2.5" />
            {node.isEntryAuthor ? <span className="font-mono text-xs text-ink-3">{ctx.isAsk ? "Asker" : "Author"}</span> : null}
            {accepted ? (
              <span className="inline-flex items-center gap-1 font-mono text-xs text-signal">
                <CheckCircleIcon weight="fill" className="size-3.5" /> Accepted answer
              </span>
            ) : null}
            <time dateTime={node.createdAt} title={longDate(node.createdAt)} suppressHydrationWarning className="ml-auto font-mono text-xs text-ink-3">
              {shortTime(node.createdAt)}
              {node.edited ? " (edited)" : ""}
            </time>
          </header>
        ) : null}

        {content}

        {node.state === "ok" || node.state === "hidden" ? (
          <div className="-ml-2 flex flex-wrap items-center gap-x-0.5">
            {canReply ? (
              <button type="button" className={linkBtn} aria-expanded={mode === "reply"} onClick={() => setMode(mode === "reply" ? "view" : "reply")}>
                <ArrowBendDownRightIcon className="size-3.5" /> Reply
              </button>
            ) : null}
            {node.canEdit && node.state === "ok" ? (
              <button type="button" className={linkBtn} title="Comments can be edited for 15 minutes after posting" onClick={() => setMode("edit")}>
                Edit
              </button>
            ) : null}
            {ctx.isAsk && ctx.viewerIsEntryAuthor && !mine && node.state === "ok" ? (
              <button
                type="button"
                className={cn(linkBtn, accepted && "text-signal")}
                disabled={pending}
                aria-pressed={accepted}
                onClick={() =>
                  start(async () => {
                    const res = await acceptAnswerAction(ctx.entryId, accepted ? null : node.id);
                    if (!res.ok) toast.error(res.error);
                    else toast.success(accepted ? "Answer unmarked" : "Marked as the accepted answer");
                  })
                }
              >
                <CheckCircleIcon className="size-3.5" weight={accepted ? "fill" : "regular"} /> {accepted ? "Accepted" : "Accept answer"}
              </button>
            ) : null}
            {!mine && node.state === "ok" ? <FlagButton targetType="comment" targetId={node.id} variant="button" /> : null}
            {node.canDelete ? (
              confirmDelete ? (
                <span className="ml-1 inline-flex items-center gap-1 text-[13px] text-ink-2">
                  Delete this comment?
                  <button
                    type="button"
                    className="inline-flex h-8 items-center rounded-md px-2 font-medium text-danger hover:bg-danger-wash disabled:opacity-50"
                    disabled={pending}
                    onClick={() =>
                      start(async () => {
                        const res = await deleteCommentAction(ctx.entryId, node.id);
                        if (!res.ok) toast.error(res.error);
                        setConfirmDelete(false);
                      })
                    }
                  >
                    Delete
                  </button>
                  <button type="button" className={linkBtn} onClick={() => setConfirmDelete(false)}>
                    Keep
                  </button>
                </span>
              ) : (
                <button type="button" className={linkBtn} onClick={() => setConfirmDelete(true)}>
                  Delete
                </button>
              )
            ) : null}
          </div>
        ) : null}

        {mode === "reply" ? (
          <div className="pt-1">
            <CommentForm id={`reply-${node.id}`} label={`Reply to ${node.author?.legalName ?? "comment"}`} submitLabel="Reply" autoFocus onSubmit={submitReply} onCancel={() => setMode("view")} />
          </div>
        ) : null}
      </article>

      {node.children.length > 0 ? (
        <ul className="ml-3 border-l border-rule pl-3.5 sm:ml-4 sm:pl-5">
          {node.children.map((child) => (
            <CommentItem key={child.id} node={child} ctx={ctx} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function Discussion({
  entryId,
  isAsk,
  viewerId,
  viewerIsEntryAuthor,
  acceptedId,
  tree,
  total,
  accepted,
}: {
  entryId: string;
  isAsk: boolean;
  viewerId: string;
  viewerIsEntryAuthor: boolean;
  acceptedId: string | null;
  tree: CommentNode[];
  total: number;
  accepted: CommentNode | null;
}) {
  const ctx: Ctx = { entryId, isAsk, viewerIsEntryAuthor, viewerId, acceptedId };
  const submitTop: Submit = async (body) => {
    const res = await createCommentAction(entryId, null, body);
    return res.ok ? { ok: true } : { ok: false, error: res.error };
  };

  return (
    <section id="discussion" aria-labelledby="discussion-title" className="scroll-mt-20 border-t border-rule pt-8">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="discussion-title" className="type-display text-[1.625rem] text-ink">
          {isAsk ? "Answers and discussion" : "Discussion"}
        </h2>
        <span className="font-mono text-xs text-ink-3 tabular-nums">{total}</span>
      </div>

      {accepted && accepted.state === "ok" && accepted.author ? (
        <div className="mt-5 border-l-2 border-signal pl-4">
          <p className="inline-flex items-center gap-1.5 font-mono text-xs text-signal">
            <CheckCircleIcon weight="fill" className="size-3.5" /> Accepted answer
          </p>
          <div className="mt-2 flex items-center gap-2 text-[13px]">
            <Avatar name={accepted.author.legalName} src={accepted.author.avatarUrl} size={24} />
            <MemberName member={accepted.author} className="max-sm:-my-2.5 max-sm:py-2.5" />
          </div>
          <Prose html={accepted.bodyHtml} className="mt-2 text-[15px] leading-relaxed" />
          <a href={`#c-${accepted.id}`} className="-mb-2.5 mt-0 inline-block py-2.5 text-[13px] text-ink-3 underline-offset-4 hover:text-ink hover:underline sm:mb-0 sm:mt-2 sm:py-0">
            View in the thread
          </a>
        </div>
      ) : null}

      <div className="mt-5">
        <CommentForm id="new-comment" label={isAsk ? "Write an answer or comment" : "Add to the discussion"} submitLabel={isAsk ? "Post" : "Comment"} onSubmit={submitTop} />
      </div>

      {tree.length > 0 ? (
        <ul className="mt-6 divide-y divide-rule border-t border-rule [&_ul_li]:border-t-0">
          {tree.map((node) => (
            <CommentItem key={node.id} node={node} ctx={ctx} />
          ))}
        </ul>
      ) : (
        <p className="mt-6 border-t border-rule pt-5 text-sm text-ink-3">{isAsk ? "No answers yet. Share what you know." : "No comments yet. Be the first to respond."}</p>
      )}
    </section>
  );
}
