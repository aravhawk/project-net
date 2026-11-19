import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { saveConnection } from "@/lib/agents/launch-kit";
import { getViewer } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { getSessionSecret } from "@/lib/env";
import { UserError } from "@/lib/errors";
import { getGithubClient, githubAppMode } from "./app";

/**
 * The two routes behind "Connect GitHub" on /build/launch-kit. `start` sends the member to GitHub to install the PN app
 * with a signed state, and `callback` checks that the person who came back is the one who left, that GitHub vouches for
 * the installation (it answers for the member's own account), and records it. The state lives in a signed httpOnly cookie
 * like the sign-in verification flows, so an installation id in a link someone else crafted attaches to nobody.
 */
const COOKIE = "pn_gh_app";
const COOKIE_PATH = "/api/github/app";
const MAX_AGE = 10 * 60;
const RETURN_TO = "/build/launch-kit";

type StatePayload = { s: string; u: string; t: number };

const mac = (payload: string) => createHmac("sha256", getSessionSecret()).update(`gh-app:${payload}`).digest("base64url");

function equal(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createInstallState(userId: string, now = Date.now()): { state: string; cookie: string } {
  const state = randomBytes(24).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ s: state, u: userId, t: now } satisfies StatePayload)).toString("base64url");
  return { state, cookie: `${payload}.${mac(payload)}` };
}

export function verifyInstallState(args: { cookie: string | undefined; state: string | null; userId: string; now?: number }): boolean {
  const { cookie, state, userId, now = Date.now() } = args;
  if (!cookie || !state) return false;
  const [payload, signature] = cookie.split(".");
  if (!payload || !signature || !equal(signature, mac(payload))) return false;
  let parsed: StatePayload;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as StatePayload;
  } catch {
    return false;
  }
  if (typeof parsed.s !== "string" || typeof parsed.u !== "string" || typeof parsed.t !== "number") return false;
  if (now - parsed.t > MAX_AGE * 1000 || parsed.t > now + 60_000) return false;
  return equal(parsed.s, state) && parsed.u === userId;
}

const to = (req: NextRequest, search = "") => {
  const res = NextResponse.redirect(new URL(`${RETURN_TO}${search}`, req.url));
  res.headers.set("Cache-Control", "no-store");
  res.cookies.set(COOKIE, "", { path: COOKIE_PATH, maxAge: 0 });
  return res;
};

export async function installStart(req: NextRequest) {
  const viewer = await getViewer();
  if (!viewer) return NextResponse.redirect(new URL("/sign-in", req.url));
  if (viewer.status !== "active") return NextResponse.redirect(new URL("/suspended", req.url));
  const client = getGithubClient();
  if (!client) return to(req, "?github=unavailable");
  const { state, cookie } = createInstallState(viewer.id);
  const res = NextResponse.redirect(new URL(client.installUrl(state), req.url));
  res.headers.set("Cache-Control", "no-store");
  res.cookies.set(COOKIE, cookie, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: COOKIE_PATH, maxAge: MAX_AGE });
  return res;
}

export async function installCallback(req: NextRequest) {
  const viewer = await getViewer();
  if (!viewer) return NextResponse.redirect(new URL("/sign-in", req.url));
  if (viewer.status !== "active") return NextResponse.redirect(new URL("/suspended", req.url));
  const params = req.nextUrl.searchParams;
  if (!verifyInstallState({ cookie: req.cookies.get(COOKIE)?.value, state: params.get("state"), userId: viewer.id })) return to(req, "?github=expired");
  const client = getGithubClient();
  if (!client) return to(req, "?github=unavailable");

  const fake = params.get("fake") === "1" && githubAppMode() === "fake";
  const installationId = fake ? 1 : Number(params.get("installation_id"));
  const code = fake ? "fake" : params.get("code");
  if (!Number.isSafeInteger(installationId) || installationId <= 0 || !code) return to(req, "?github=denied");
  try {
    const { accountLogin } = await client.completeInstall({ code, installationId });
    await saveConnection(await getDb(), viewer.id, { installationId, accountLogin });
  } catch (err) {
    if (err instanceof UserError) return to(req, `?github=${err.code === "forbidden" ? "forbidden" : err.message.startsWith("Install Project Network on your own") ? "account" : "failed"}`);
    throw err;
  }
  return to(req);
}
