import type { RunnerConfig } from "../../../lib/agents/runner-config";

const SLUG = /^[a-z0-9][a-z0-9-]{2,38}$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;

/**
 * A branch name git itself accepts (git check-ref-format --branch), so any default branch GitHub reports can be cloned. It also
 * cannot start with a dash, which would read as an option.
 */
export function isGitBranchName(name: string): boolean {
  if (name.length === 0 || name.length > 255 || name === "@" || name.startsWith("-")) return false;
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(name) || name.includes("..") || name.includes("@{") || name.includes("//")) return false;
  if (name.startsWith("/") || name.endsWith("/") || name.endsWith(".")) return false;
  return name.split("/").every((part) => !part.startsWith(".") && !part.endsWith(".lock"));
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string" || value === "") throw new Error(`run.json: ${name} must be a non-empty string.`);
  return value;
}

function positive(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw new Error(`run.json: ${name} must be a positive number.`);
  return value;
}

function flag(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") throw new Error(`run.json: ${name} must be true or false.`);
  return value;
}

function origin(value: unknown, name: string): string {
  const url = text(value, name);
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("protocol");
  } catch {
    throw new Error(`run.json: ${name} must be an http or https URL.`);
  }
  return url.replace(/\/+$/, "");
}

/** Checks the Launch Kit part of run.json: the repository, a clone URL that can only be that repository on GitHub, and the outputs asked for. */
function parseLaunchKit(raw: unknown): NonNullable<RunnerConfig["launchKit"]> {
  if (typeof raw !== "object" || raw === null) throw new Error("run.json: launchKit must be an object.");
  const k = raw as Record<string, unknown>;
  const repo = text(k.repo, "launchKit.repo");
  if (!REPO.test(repo)) throw new Error("run.json: launchKit.repo must look like owner/name.");
  const cloneUrl = text(k.cloneUrl, "launchKit.cloneUrl");
  if (cloneUrl !== `https://github.com/${repo}.git`) throw new Error(`run.json: launchKit.cloneUrl must be https://github.com/${repo}.git.`);
  if (typeof k.repoId !== "number" || !Number.isSafeInteger(k.repoId) || k.repoId <= 0) throw new Error("run.json: launchKit.repoId must be a positive integer.");
  const branch = text(k.branch, "launchKit.branch");
  if (!isGitBranchName(branch)) throw new Error("run.json: launchKit.branch is not a valid branch name.");
  const outputs = k.outputs as Record<string, unknown> | null | undefined;
  if (typeof outputs !== "object" || outputs === null) throw new Error("run.json: launchKit.outputs must be an object.");
  const asked = { readme: flag(outputs.readme, "launchKit.outputs.readme"), gif: flag(outputs.gif, "launchKit.outputs.gif"), cover: flag(outputs.cover, "launchKit.outputs.cover"), posts: flag(outputs.posts, "launchKit.outputs.posts") };
  if (!asked.readme && !asked.gif && !asked.cover && !asked.posts) throw new Error("run.json: launchKit.outputs asks for nothing.");
  return { repo, repoId: k.repoId, branch, cloneUrl, token: text(k.token, "launchKit.token"), outputs: asked };
}

/** The worker identity, when there is one: a Linux user name the tenant script creates (`w_` and up to 20 letters or digits). */
function parseWorker(raw: unknown): RunnerConfig["worker"] {
  if (raw === undefined || raw === null) return null;
  const user = typeof raw === "object" ? (raw as Record<string, unknown>).user : undefined;
  if (typeof user !== "string" || !/^w_[a-z0-9]{1,20}$/.test(user)) throw new Error("run.json: worker.user is not a valid worker user name.");
  return { user };
}

/** Checks a parsed run.json and normalises the addresses: no trailing slash on the origins, one on `appUrl`. */
export function parseRunnerConfig(raw: unknown): RunnerConfig {
  if (typeof raw !== "object" || raw === null) throw new Error("run.json must hold a JSON object.");
  const c = raw as Record<string, unknown>;
  if (c.mode !== "build" && c.mode !== "edit") throw new Error('run.json: mode must be "build" or "edit".');
  if (c.agent !== "ship_it" && c.agent !== "remix" && c.agent !== "launch_kit") throw new Error("run.json: agent is not known.");
  const slug = text(c.slug, "slug");
  if (!SLUG.test(slug)) throw new Error("run.json: slug is not a valid app slug.");
  const version = text(c.version, "version");
  if (!VERSION.test(version)) throw new Error("run.json: version is not a valid version id.");

  const caps = c.caps as Record<string, unknown> | undefined;
  const ports = c.ports as Record<string, unknown> | undefined;
  const source = c.source as Record<string, unknown> | null | undefined;
  if (c.mode === "edit" && !source) throw new Error("run.json: an edit needs a source.");
  if (c.agent === "launch_kit" && !c.launchKit) throw new Error("run.json: a Launch Kit run needs launchKit.");

  return {
    runId: text(c.runId, "runId"),
    agent: c.agent,
    mode: c.mode,
    prompt: text(c.prompt, "prompt"),
    proxyUrl: origin(c.proxyUrl, "proxyUrl"),
    appsUrl: origin(c.appsUrl, "appsUrl"),
    appUrl: `${origin(c.appUrl, "appUrl")}/`,
    slug,
    version,
    deployToken: text(c.deployToken, "deployToken"),
    source: source ? { token: text(source.token, "source.token"), slug: text(source.slug, "source.slug") } : null,
    launchKit: c.launchKit ? parseLaunchKit(c.launchKit) : null,
    previewUrl: typeof c.previewUrl === "string" && c.previewUrl ? c.previewUrl : null,
    worker: parseWorker(c.worker),
    caps: { steps: positive(caps?.steps, "caps.steps"), minutes: positive(caps?.minutes, "caps.minutes") },
    ports: { start: positive(ports?.start, "ports.start"), end: positive(ports?.end, "ports.end") },
  };
}
