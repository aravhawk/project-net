import type { NextRequest } from "next/server";
import { oauthCallback } from "@/lib/identity/oauth-routes";

export const runtime = "nodejs";

export function GET(req: NextRequest) {
  return oauthCallback("github", req);
}
