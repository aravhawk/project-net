import { readFile } from "node:fs/promises";
import path from "node:path";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { getActiveApiViewer } from "@/lib/auth/api";
import { getDb } from "@/lib/db";
import { agentsMode } from "@/lib/agents/env";
import { getRun } from "@/lib/agents/runs";
import { getSandboxProvider } from "@/lib/agents/sandbox";
import type { FakeSandboxProvider } from "@/lib/agents/sandbox/fake";

export const runtime = "nodejs";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
};

/**
 * Development only: serves the app the fake sandbox "built" for one of your own runs, standing in for the apps Worker.
 * It answers 404 in every other mode, so it can never expose files on a real deployment.
 */
export async function GET(_req: NextRequest, ctx: RouteContext<"/api/agents/dev-preview/[runId]/[[...path]]">) {
  const notFound = () => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  if (agentsMode() !== "fake") return notFound();
  const viewer = await getActiveApiViewer();
  const params = await ctx.params;
  const runId = z.uuid().safeParse(params.runId);
  if (!viewer || !runId.success) return notFound();
  if (!(await getRun(await getDb(), viewer.id, runId.data))) return notFound();
  const provider = await getSandboxProvider();
  if (provider.name !== "fake") return notFound();
  const dir = (provider as FakeSandboxProvider).previewDir(runId.data);
  if (!dir) return notFound();
  const segments = params.path ?? [];
  if (segments.some((s) => s === ".." || s.includes("/") || s.includes(String.fromCharCode(92)))) return notFound();
  const file = path.join(dir, ...(segments.length ? segments : ["index.html"]));
  if (!file.startsWith(dir + path.sep)) return notFound();
  try {
    const raw = await readFile(file);
    // Next.js drops the trailing slash of the preview address, which would break the app's relative links; a base tag restores them.
    const body = path.extname(file) === ".html" ? Buffer.from(raw.toString("utf8").replace(/<head[^>]*>/i, (head) => `${head}<base href="/api/agents/dev-preview/${runId.data}/">`)) : raw;
    return new Response(new Uint8Array(body), {
      headers: {
        "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'self' 'unsafe-inline' data: blob:; frame-ancestors 'self'",
      },
    });
  } catch {
    return notFound();
  }
}
