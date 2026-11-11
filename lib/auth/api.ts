import "server-only";
import { getViewer } from "./viewer";
import type { User } from "@/lib/db/schema";

/**
 * Route-handler equivalent of requireActiveMember: returns the member or null (callers answer 401 JSON instead of
 * redirecting). A member qualifies once verification is complete (status "active"). onboardedAt is intentionally NOT
 * required: the onboarding flow itself uploads an avatar. Suspended, banned, deleted, pending members, and members who
 * asked to delete their account, get nothing.
 */
export async function getActiveApiViewer(): Promise<User | null> {
  const viewer = await getViewer();
  return viewer && viewer.status === "active" && !viewer.deletionRequestedAt ? viewer : null;
}

/** Reject cross-site browser requests to cookie-authenticated mutation endpoints. */
export function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (origin) {
    try {
      return new URL(origin).host === req.headers.get("host");
    } catch {
      return false;
    }
  }
  return req.headers.get("sec-fetch-site") !== "cross-site";
}
