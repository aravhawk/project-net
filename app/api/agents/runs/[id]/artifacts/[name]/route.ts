import type { NextRequest } from "next/server";
import { z } from "zod";
import { getActiveApiViewer } from "@/lib/auth/api";
import { getDb } from "@/lib/db";
import { fetchArtifact } from "@/lib/agents/launch-kit";
import { isLaunchKitArtifactName } from "@/lib/agents/limits";
import { getRun } from "@/lib/agents/runs";

export const runtime = "nodejs";

const privateHeaders = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

/**
 * A file one of the member's Launch Kit runs made (the demo GIF, a cover, the chart), for the run page to show and the
 * member to download. Only the owner can read it, and only images are served, with nosniff, so a file can never run as a page.
 */
export async function GET(req: NextRequest, ctx: RouteContext<"/api/agents/runs/[id]/artifacts/[name]">) {
  const notFound = () => new Response("Not found", { status: 404, headers: privateHeaders });
  const viewer = await getActiveApiViewer();
  if (!viewer) return Response.json({ error: "Sign in to continue." }, { status: 401, headers: privateHeaders });
  const params = await ctx.params;
  const id = z.uuid().safeParse(params.id);
  if (!id.success || !isLaunchKitArtifactName(params.name)) return notFound();
  const run = await getRun(await getDb(), viewer.id, id.data);
  if (!run || run.agent !== "launch_kit") return notFound();
  let file;
  try {
    file = await fetchArtifact(run, params.name);
  } catch {
    return Response.json({ error: "The run's files could not be read right now. Try again in a moment." }, { status: 503, headers: privateHeaders });
  }
  if (!file) return notFound();
  const headers: Record<string, string> = {
    ...privateHeaders,
    "Content-Type": file.contentType === "image/png" || file.contentType === "image/gif" ? file.contentType : "application/octet-stream",
    "Content-Length": String(file.bytes.byteLength),
  };
  if (req.nextUrl.searchParams.get("download") === "1") headers["Content-Disposition"] = `attachment; filename="${params.name}"`;
  return new Response(new Uint8Array(file.bytes), { headers });
}
