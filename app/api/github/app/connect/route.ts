import type { NextRequest } from "next/server";
import { installStart } from "@/lib/github/app-routes";

export const runtime = "nodejs";

export function GET(req: NextRequest) {
  return installStart(req);
}
