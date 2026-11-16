import "server-only";
import type { DbOrTx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { UserError } from "@/lib/errors";
import { htmlEmail, type MailMessage } from "@/lib/mail";
import { rateLimit } from "@/lib/rate-limit";
import { BUG_DETAILS_MAX, BUG_DETAILS_MIN, BUG_SUMMARY_MAX, BUG_SUMMARY_MIN, BUG_WHERE_MAX } from "./limits";

export type BugReportInput = { summary: string; details: string; where?: string; userAgent?: string | null };

/** The shared counter's key suffix: "bugReportAll:all". Member counters end in a user id, so account deletion never touches it. */
const GLOBAL_KEY = "all";

/** The generic "try again later" from rateLimit, with wording that says which limit was hit. */
async function limit(db: DbOrTx, action: "bugReportBurst" | "bugReport" | "bugReportAll", key: string, message: string) {
  try {
    await rateLimit(db, action, key);
  } catch (err) {
    if (err instanceof UserError && err.code === "rate_limited") throw new UserError(message, "rate_limited");
    throw err;
  }
}

/** NUL cannot be stored in Postgres text or jsonb, and other control characters only garble the log. Newlines and tabs stay. */
const clean = (value: string) =>
  value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();

/**
 * A member reports a bug. There is no table for this, so the report is an audit log entry (`bug.report`) that
 * moderators read in the admin audit log. Rate limited per member. Returns the cleaned report so the caller can also
 * pass it on by email.
 */
export async function submitBugReport(db: DbOrTx, userId: string, input: BugReportInput) {
  const summary = clean(input.summary).replace(/\s*\n\s*/g, " ");
  const details = clean(input.details);
  const where = clean(input.where ?? "").replace(/\s*\n\s*/g, " ");
  const userAgent = clean(input.userAgent ?? "").slice(0, 300);

  if (summary.length < BUG_SUMMARY_MIN) throw new UserError("Give the problem a short title.", "invalid");
  if (summary.length > BUG_SUMMARY_MAX) throw new UserError(`Keep the title under ${BUG_SUMMARY_MAX} characters.`, "invalid");
  if (details.length < BUG_DETAILS_MIN) throw new UserError("Tell us a little more about what happened.", "invalid");
  if (details.length > BUG_DETAILS_MAX) throw new UserError(`Keep the description under ${BUG_DETAILS_MAX.toLocaleString("en")} characters.`, "invalid");
  if (where.length > BUG_WHERE_MAX) throw new UserError(`Keep the location under ${BUG_WHERE_MAX} characters.`, "invalid");

  // Each check is one atomic upsert in Postgres, so any number of simultaneous requests are counted one by one: only
  // the first `max` get through. Order matters: the member's own limits come first, so a member who is already over
  // them never uses up the shared daily budget.
  await limit(db, "bugReportBurst", userId, "You have sent several reports recently. Please wait a while before sending another.");
  await limit(db, "bugReport", userId, "You have reached today's limit for bug reports. Please try again tomorrow.");
  await limit(db, "bugReportAll", GLOBAL_KEY, "We are receiving a lot of reports right now. Please try again later.");
  await audit(db, userId, "bug.report", undefined, { summary, details, where: where || null, userAgent: userAgent || null });
  return { summary, details, where, userAgent };
}

/** The notification for the support inbox. The subject is a single line; every field is escaped in the HTML part. */
export function bugReportEmail(
  to: string,
  report: { summary: string; details: string; where: string; userAgent: string },
  reporter: { legalName: string; handle: string; memberNo: string },
): MailMessage {
  const subject = `Bug report: ${report.summary}`.replace(/\s+/g, " ").slice(0, 200);
  const who = `${reporter.legalName} (@${reporter.handle}, member ${reporter.memberNo})`;
  const lines = [`From: ${who}`, report.where ? `Where: ${report.where}` : null, report.userAgent ? `Browser: ${report.userAgent}` : null].filter(
    (l): l is string => l !== null,
  );
  const text = `${report.details}\n\n${lines.join("\n")}\n\nAlso saved in the admin audit log as bug.report.`;
  const html = htmlEmail({
    paragraphs: [report.summary, ...report.details.split(/\n{2,}/), ...lines],
    footer: "Also saved in the admin audit log as bug.report.",
  });
  return { to, subject, text, html };
}
