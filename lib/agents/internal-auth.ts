import "server-only";
import { verifyBody } from "./signing";
import { getAgentProxySecret } from "./env";

/**
 * Server to server calls from the Workers carry a signed body (lib/agents/signing.ts). Returns the raw body when the
 * signature is genuine, or null. The body is read once here, so the handler parses the returned text.
 */
export async function readSignedBody(req: Request): Promise<string | null> {
  const body = await req.text();
  const ok = await verifyBody(getAgentProxySecret(), body, {
    timestamp: req.headers.get("x-pn-timestamp"),
    signature: req.headers.get("x-pn-signature"),
  });
  return ok ? body : null;
}

export const noStore = { "Cache-Control": "no-store" };
export const unauthorized = () => Response.json({ error: "unauthorized" }, { status: 401, headers: noStore });
