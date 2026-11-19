import type { NextRequest } from "next/server";
import { installCallback } from "@/lib/github/app-routes";

export const runtime = "nodejs";

export function GET(req: NextRequest) {
  return installCallback(req);
}
