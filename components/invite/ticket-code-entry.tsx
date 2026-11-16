"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowRightIcon, CircleNotchIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { cn } from "@/lib/utils";
import { CODE_BODY_LENGTH, formatCode, isCompleteCode, joinPath, parseCodeInput } from "./code-format";
import { haptic } from "@/lib/haptics";

/**
 * Invitation code field with a submit button. Client leaf used inside the `entry` Ticket.
 *
 * - Auto-uppercases and inserts hyphens as you type (`PN-XXXX-XXXX`).
 * - Accepts a pasted code or a full `/join/<code>` link.
 * - Submitting a complete code navigates to `/join/<code>`; the join page validates it.
 */
export function TicketCodeEntry({ className }: { className?: string }) {
  const router = useRouter();
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function update(next: string) {
    setBody(next);
    if (error) setError(null);
  }

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (!isCompleteCode(body)) {
      haptic("error");
      setError(
        body.length === 0
          ? "Enter the code from your invitation."
          : `That code is incomplete. After PN, a code has ${CODE_BODY_LENGTH} characters.`,
      );
      inputRef.current?.focus();
      return;
    }
    startTransition(() => router.push(joinPath(body)));
  }

  return (
    <form onSubmit={onSubmit} noValidate className={cn("grid gap-4", className)} aria-label="Enter an invitation code">
      <Field
        label="Invitation code"
        htmlFor={id}
        hint="You can also paste the full link from your invitation."
        error={error}
      >
        <Input
          ref={inputRef}
          id={id}
          name="code"
          value={formatCode(body)}
          onChange={(e) => update(parseCodeInput(e.target.value))}
          onPaste={(e) => {
            e.preventDefault();
            update(parseCodeInput(e.clipboardData.getData("text")));
          }}
          placeholder="PN-XXXX-XXXX"
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          aria-invalid={error ? true : undefined}
          aria-describedby={[`${id}-hint`, error ? `${id}-error` : null].filter(Boolean).join(" ")}
          className="h-14 font-mono text-xl tracking-[0.12em] uppercase placeholder:tracking-[0.12em] sm:text-[1.375rem]"
        />
      </Field>
      <Button type="submit" variant="signal" size="lg" disabled={pending} className="h-11 w-full sm:w-auto sm:self-start">
        {pending ? (
          <>
            <CircleNotchIcon aria-hidden className="animate-spin" />
            Opening
          </>
        ) : (
          <>
            Continue
            <ArrowRightIcon aria-hidden />
          </>
        )}
      </Button>
    </form>
  );
}
