import type { NextRequest } from "next/server";
import { oauthStart } from "@/lib/identity/oauth-routes";

export const runtime = "nodejs";

export function GET(req: NextRequest) {
  return oauthStart("github", req);
}
