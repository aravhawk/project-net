import { getDb } from "@/lib/db";
import { getViewer } from "@/lib/auth/viewer";
import { unreadCount } from "@/lib/notifications/queries";

const headers = { "Cache-Control": "no-store" };

/** Polled by the shell every 30 seconds and on focus. */
export async function GET() {
  const viewer = await getViewer();
  if (!viewer || viewer.status !== "active" || viewer.deletionRequestedAt) {
    return Response.json({ error: "unauthorized" }, { status: 401, headers });
  }
  const count = await unreadCount(await getDb(), viewer.id);
  return Response.json({ count }, { headers });
}
