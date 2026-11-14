import type { Metadata } from "next";
import Link from "next/link";
import { ImageIcon } from "@phosphor-icons/react/dist/ssr";
import { requireStaff } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { listHeldUploads } from "@/lib/moderation/queries";
import { getHashMatchProvider } from "@/lib/moderation/hash-match";
import { getMediaBase } from "@/lib/media-config";
import { UPLOAD_PURPOSE_LABEL } from "@/lib/moderation/labels";
import { relativeTime } from "@/lib/format";
import { ConsoleSection } from "@/components/admin/section";
import { EmptyState } from "@/components/shell/page";
import { StaffMember } from "@/components/moderation/staff-member";
import { HeldImage, UploadActions } from "@/components/moderation/review-actions";

export const metadata: Metadata = { title: "Images" };

export default async function ImagesPage() {
  await requireStaff();
  const held = await listHeldUploads(await getDb());
  const matching = getHashMatchProvider().configured;
  const cloudflare = Boolean(getMediaBase());

  return (
    <ConsoleSection
      title="Held images"
      description="The scanner was unsure about these. Only the member and staff can see them. Thumbnails stay blurred until you reveal them."
    >
      {held.length === 0 ? (
        <EmptyState icon={<ImageIcon />} title="No images held" body="Images that need a human look will wait here. Clean ones are approved without anyone seeing them." />
      ) : (
        <ol className="divide-y divide-rule border-y border-rule">
          {held.map((u) => (
            <li key={u.id} className="grid gap-5 px-4 py-6 sm:px-6 md:grid-cols-[16rem_minmax(0,1fr)] md:gap-8 lg:grid-cols-[16rem_minmax(0,1fr)_14rem]">
              <HeldImage id={u.id} purpose={u.purpose} alt={`${UPLOAD_PURPOSE_LABEL[u.purpose]} uploaded by ${u.owner?.legalName ?? "a member"}`} />
              <div className="grid min-w-0 content-start gap-3">
                <p className="type-meta flex flex-wrap gap-x-3 gap-y-1">
                  <span>{UPLOAD_PURPOSE_LABEL[u.purpose]}</span>
                  {u.width && u.height ? (
                    <span>
                      {u.width} by {u.height}
                    </span>
                  ) : null}
                  <span>Uploaded {relativeTime(u.createdAt)}</span>
                </p>
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[15px] text-ink-2">
                  <span>From</span>
                  {u.owner ? <StaffMember member={u.owner} /> : <span>a removed member</span>}
                  {u.owner && u.owner.status !== "deleted" ? (
                    <Link href={`/mod/members/${u.owner.handle}`} className="text-[13px] text-signal underline underline-offset-2">
                      Review member
                    </Link>
                  ) : null}
                </p>
                <div>
                  <p className="text-[13px] font-medium text-ink">Why it was held</p>
                  <ul className="mt-1 grid gap-0.5">
                    {u.reasons.map((r) => (
                      <li key={r} className="font-mono text-[13px] text-ink-2">
                        {r}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
              <div className="md:col-span-2 lg:col-span-1 lg:border-l lg:border-rule lg:pl-6">
                <UploadActions uploadId={u.id} />
                <p className="mt-2 max-w-[40ch] text-[13px] leading-snug text-ink-3">Rejecting deletes the image and tells the member.</p>
              </div>
            </li>
          ))}
        </ol>
      )}
      {cloudflare || !matching ? (
        <p className="mt-6 max-w-[62ch] px-4 text-[13px] leading-relaxed text-ink-3 sm:px-6">
          {cloudflare
            ? "Approved images are served through Cloudflare, whose scanner checks them against known abuse imagery the first time each one is viewed (not when it is uploaded). A match is blocked at Cloudflare and the site operator is emailed. The upload scanner still checks every image before it is approved."
            : "Matching against known abuse imagery is not connected. Uploads are checked by the scanner only."}
        </p>
      ) : null}
    </ConsoleSection>
  );
}
