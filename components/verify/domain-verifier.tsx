"use client";

import { useActionState, useEffect, useId, useState, useTransition } from "react";
import { CircleNotchIcon, PlusIcon, TrashIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { addDomainClaimAction, checkDomainClaimAction, removeDomainClaimAction } from "@/app/actions/verify";
import { fieldError, formError } from "@/components/forms/form-message";
import { CopyButton } from "@/components/forms/copy-button";
import { SubmitButton } from "@/components/forms/submit-button";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { relativeTime } from "@/lib/format";
import type { DomainClaimView } from "@/lib/identity/verify";
import { useFormHaptics } from "@/components/haptics/use-form-haptics";

function CopyRow({ label, value, mono = true }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="grid gap-1.5 sm:grid-cols-[4.5rem_minmax(0,1fr)_auto] sm:items-center sm:gap-3">
      <dt className="text-[13px] text-ink-3">{label}</dt>
      <dd className={`min-w-0 break-all rounded-md border border-rule bg-paper-2 px-2.5 py-1.5 text-[13px] leading-snug text-ink ${mono ? "font-mono" : ""}`}>{value}</dd>
      <CopyButton value={value} ariaLabel={`Copy ${label.toLowerCase()}`} size="xs" className="h-10 px-3 sm:h-7 sm:min-w-[5.25rem] sm:px-2.5" />
    </div>
  );
}

function Claim({ claim }: { claim: DomainClaimView }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(claim.lastError);
  const [checkedAt, setCheckedAt] = useState<Date | null>(claim.lastCheckedAt);
  const { instructions: ins } = claim;

  function check() {
    setError(null);
    start(async () => {
      const res = await checkDomainClaimAction(claim.id);
      if (res?.ok) {
        toast.success(`${claim.domain} is verified.`);
      } else if (res && !res.ok) {
        setError(res.error);
        setCheckedAt(new Date());
      }
    });
  }

  function remove() {
    start(async () => {
      const res = await removeDomainClaimAction(claim.id);
      if (res && !res.ok) toast.error(res.error);
    });
  }

  return (
    <li className="grid gap-5 py-6 first:pt-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="font-mono text-[15px] text-ink">{claim.domain}</p>
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" variant="signal" onClick={check} disabled={pending} aria-busy={pending} className="h-10 sm:h-8">
            {pending ? <CircleNotchIcon aria-hidden className="animate-spin" /> : null}
            {pending ? "Checking" : "Check now"}
          </Button>
          <Button type="button" size="icon-sm" variant="ghost" onClick={remove} disabled={pending} aria-label={`Remove ${claim.domain}`} className="size-10 sm:size-8">
            <TrashIcon aria-hidden />
          </Button>
        </div>
      </div>

      <div className="grid gap-3">
        <p className="text-sm font-medium text-ink">Add a DNS record</p>
        <dl className="grid gap-3">
          <CopyRow label="Type" value={ins.dnsType} />
          <CopyRow label="Name" value={ins.dnsName} />
          <CopyRow label="Value" value={ins.dnsValue} />
        </dl>
      </div>

      <div className="grid gap-3">
        <p className="text-sm font-medium text-ink">Or publish a file</p>
        <p className="text-[13px] leading-snug text-ink-3">Serve a plain text file at this address over HTTPS, containing only the value below.</p>
        <dl className="grid gap-3">
          <CopyRow label="Address" value={ins.fileUrl} />
          <CopyRow label="Contents" value={ins.fileBody} />
        </dl>
      </div>

      {error ? (
        <p role="alert" className="text-[13px] leading-snug text-danger">
          {error}
          {checkedAt ? (
            <span className="text-ink-3" suppressHydrationWarning>
              {" "}
              Last checked {relativeTime(checkedAt)}.
            </span>
          ) : null}
        </p>
      ) : null}
    </li>
  );
}

/** Domain ownership: add a domain, then prove it with a DNS TXT record or a well-known file. */
export function DomainVerifier({ claims }: { claims: DomainClaimView[] }) {
  const [state, action] = useActionState(addDomainClaimAction, null);
  useFormHaptics(state);
  const id = useId();
  const domainError = fieldError(state, "domain");
  const general = formError(state, ["domain"]);

  // A transient confirmation, not a standing line under the form: the claim itself appears above.
  useEffect(() => {
    if (state?.ok && state.message) toast.success(state.message);
  }, [state]);

  return (
    <div className="grid gap-6">
      {claims.length > 0 ? (
        <ul className="m-0 grid list-none divide-y divide-rule border-b border-rule p-0 pb-0">
          {claims.map((claim) => (
            <Claim key={claim.id} claim={claim} />
          ))}
        </ul>
      ) : null}

      <form action={action} noValidate className="grid gap-3">
        <Field
          label={claims.length > 0 ? "Add another domain" : "Domain name"}
          htmlFor={`${id}-domain`}
          hint="A domain you control, like example.com. If your name appears on its home page, your name is approved automatically."
          error={domainError}
        >
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              id={`${id}-domain`}
              name="domain"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="example.com"
              aria-invalid={domainError ? true : undefined}
              aria-describedby={`${id}-domain-hint${domainError ? ` ${id}-domain-error` : ""}`}
              className="h-11 font-mono sm:flex-1"
            />
            <SubmitButton variant="outline" size="lg" pendingLabel="Adding" className="h-11 sm:px-5">
              <PlusIcon aria-hidden /> Add domain
            </SubmitButton>
          </div>
        </Field>
        {general ? (
          <p role="alert" className="text-[13px] leading-snug text-danger">
            {general}
          </p>
        ) : null}
      </form>
    </div>
  );
}
