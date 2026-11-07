"use client";

import { useActionState, useId, useState } from "react";
import { PlusIcon, TrashIcon } from "@phosphor-icons/react";
import { updateProfileAction } from "@/app/actions/settings";
import { fieldError, formError, FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { ImageUpload } from "@/components/upload/image-upload";

const BIO_MAX = 280;
const MAX_LINKS = 5;

type LinkRow = { label: string; url: string };

export function ProfileForm({
  initial,
  projects,
}: {
  initial: {
    bio: string;
    location: string;
    pronouns: string;
    links: LinkRow[];
    currentProjectId: string | null;
    avatar: { id: string; url: string | null } | null;
  };
  projects: { id: string; title: string }[];
}) {
  const [state, action] = useActionState(updateProfileAction, null);
  const id = useId();
  const [avatar, setAvatar] = useState(initial.avatar);
  const [bio, setBio] = useState(initial.bio);
  const [links, setLinks] = useState<LinkRow[]>(initial.links);
  const bioError = fieldError(state, "bio");
  const linksError = fieldError(state, "links");
  const avatarError = fieldError(state, "avatar");
  const projectError = fieldError(state, "currentProjectId");
  const general = formError(state, ["bio", "links", "avatar", "currentProjectId"]);

  const setLink = (i: number, patch: Partial<LinkRow>) => setLinks((rows) => rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <form action={action} noValidate className="grid gap-9">
      <input type="hidden" name="avatarUploadId" value={avatar?.id ?? ""} />
      <input type="hidden" name="links" value={JSON.stringify(links)} />

      <section aria-labelledby={`${id}-photo`} className="grid gap-3">
        <h2 id={`${id}-photo`} className="text-sm font-medium text-ink">
          Photo
        </h2>
        <ImageUpload purpose="avatar" value={avatar} onChange={setAvatar} label="Profile photo" className="max-w-[20rem]" />
        {avatarError ? (
          <p role="alert" className="text-[13px] text-danger">
            {avatarError}
          </p>
        ) : null}
        <p className="text-[13px] leading-snug text-ink-3">Shown as a small square next to your name. New photos are checked before other members see them.</p>
      </section>

      <Field
        label="Bio"
        htmlFor={`${id}-bio`}
        hint={
          <span className="flex items-baseline justify-between gap-4">
            <span>What you work on, in a sentence or two.</span>
            <span className="font-mono text-xs tabular-nums">
              {bio.length} / {BIO_MAX}
            </span>
          </span>
        }
        error={bioError}
      >
        <Textarea
          id={`${id}-bio`}
          name="bio"
          rows={3}
          maxLength={BIO_MAX}
          value={bio}
          onChange={(e) => setBio(e.target.value)}
          aria-invalid={bioError ? true : undefined}
          aria-describedby={`${id}-bio-hint${bioError ? ` ${id}-bio-error` : ""}`}
        />
      </Field>

      <div className="grid gap-6 sm:grid-cols-2">
        <Field label="Location" htmlFor={`${id}-location`} optional>
          <Input id={`${id}-location`} name="location" defaultValue={initial.location} maxLength={60} autoComplete="off" />
        </Field>
        <Field label="Pronouns" htmlFor={`${id}-pronouns`} optional>
          <Input id={`${id}-pronouns`} name="pronouns" defaultValue={initial.pronouns} maxLength={30} autoComplete="off" />
        </Field>
      </div>

      <fieldset className="grid gap-3">
        <legend className="mb-1 text-sm font-medium text-ink">Links</legend>
        {links.length > 0 ? (
          <ul className="m-0 grid list-none gap-3 p-0">
            {links.map((link, i) => (
              <li key={i} className="grid grid-cols-[minmax(0,1fr)_2.5rem] items-start gap-2 sm:grid-cols-[10rem_minmax(0,1fr)_2.5rem]">
                <Input
                  aria-label={`Link ${i + 1} label`}
                  value={link.label}
                  maxLength={40}
                  placeholder="Label"
                  onChange={(e) => setLink(i, { label: e.target.value })}
                  className="col-start-1 row-start-1"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-lg"
                  aria-label={`Remove link ${i + 1}`}
                  onClick={() => setLinks((rows) => rows.filter((_, j) => j !== i))}
                  className="col-start-2 row-start-1 size-10 sm:col-start-3"
                >
                  <TrashIcon aria-hidden />
                </Button>
                <Input
                  aria-label={`Link ${i + 1} address`}
                  type="url"
                  inputMode="url"
                  autoCapitalize="none"
                  autoCorrect="off"
                  value={link.url}
                  placeholder="https://"
                  onChange={(e) => setLink(i, { url: e.target.value })}
                  className="col-span-2 row-start-2 sm:col-span-1 sm:col-start-2 sm:row-start-1"
                />
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex items-center gap-3">
          <Button type="button" variant="outline" size="sm" disabled={links.length >= MAX_LINKS} onClick={() => setLinks((rows) => [...rows, { label: "", url: "" }])}>
            <PlusIcon aria-hidden /> Add link
          </Button>
          <span className="ml-auto font-mono text-xs tabular-nums text-ink-3">
            {links.length} / {MAX_LINKS}
          </span>
        </div>
        {linksError ? (
          <p role="alert" className="text-[13px] text-danger">
            {linksError}
          </p>
        ) : null}
      </fieldset>

      <Field
        label="Currently working on"
        htmlFor={`${id}-project`}
        optional
        hint={projects.length === 0 ? "Post a project first, then you can feature it here." : "One of your projects, shown on your profile."}
        error={projectError}
      >
        <Select id={`${id}-project`} name="currentProjectId" defaultValue={initial.currentProjectId ?? ""} disabled={projects.length === 0}>
          <option value="">Nothing featured</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </Select>
      </Field>

      {general ? (
        <p role="alert" className="text-[13px] leading-snug text-danger">
          {general}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-4 border-t border-rule pt-6">
        <SubmitButton pendingLabel="Saving" className="h-11 w-full sm:w-auto sm:px-6">
          Save profile
        </SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}
