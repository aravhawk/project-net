"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { toResult } from "@/lib/errors";
import { memberNo } from "@/lib/format";
import { sendMail } from "@/lib/mail";
import { bugReportEmail, submitBugReport } from "@/lib/support/bug-report";

// Coarse caps only, to bound what a hand-made POST can send. The service enforces the real limits with readable errors.
const input = z.object({ summary: z.string().max(1000), details: z.string().max(20000), where: z.string().max(1000).optional() });

/**
 * Any active member can report a bug. The report is saved first (audit log), then emailed to SUPPORT_EMAIL when that is
 * set. A failed email never fails the report: it is already saved and moderators can read it in the admin audit log.
 */
export async function reportBugAction(raw: { summary: string; details: string; where?: string }) {
  const viewer = await requireActiveMember();
  const parsed = input.safeParse(raw);
  if (!parsed.success) return { ok: false as const, error: "That report is too long.", code: "invalid" };

  const userAgent = (await headers()).get("user-agent");
  const res = await toResult(async () => submitBugReport(await getDb(), viewer.id, { ...parsed.data, userAgent }));
  if (!res.ok) return res;

  const support = process.env.SUPPORT_EMAIL?.trim();
  if (support) {
    try {
      await sendMail(bugReportEmail(support, res.data, { legalName: viewer.legalName, handle: viewer.handle, memberNo: memberNo(viewer.memberNo) }));
    } catch (err) {
      console.error("[bug-report] email to support failed:", err instanceof Error ? err.message : "unknown error");
    }
  }
  return { ok: true as const, data: undefined };
}
