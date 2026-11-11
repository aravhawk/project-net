import type { NextRequest } from "next/server";
import { verifyWebhook } from "@clerk/nextjs/webhooks";
import { deleteClerkUser } from "@/lib/auth/clerk-admin";
import { handleClerkWebhook } from "@/lib/auth/clerk-webhook";
import { getDb } from "@/lib/db";
import { clerkWebhookSecret } from "@/lib/env";

export const runtime = "nodejs";

const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * Clerk webhooks (user.created, user.updated, user.deleted). Authenticated by the Svix signature over the raw body
 * (CLERK_WEBHOOK_SIGNING_SECRET), not by cookies, so proxy.ts skips this path. Anything unsigned is a 400 and never
 * reaches the database. A handler failure answers 500 so Svix retries (every branch is idempotent).
 */
export async function POST(req: NextRequest) {
  if (!clerkWebhookSecret) return json({ error: "webhook_not_configured" }, 503);

  let event;
  try {
    event = await verifyWebhook(req, { signingSecret: clerkWebhookSecret });
  } catch {
    return json({ error: "invalid_signature" }, 400);
  }

  try {
    const outcome = await handleClerkWebhook(await getDb(), event, { deleteClerkUser });
    return json({ ok: true, ...outcome }, 200);
  } catch (err) {
    console.error(`clerk webhook ${event.type} failed`, err);
    return json({ error: "handler_failed" }, 500);
  }
}
