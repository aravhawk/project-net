import type { RunnerConfig } from "../../../lib/agents/runner-config";

const SLUG = /^[a-z0-9][a-z0-9-]{2,38}$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function text(value: unknown, name: string): string {
  if (typeof value !== "string" || value === "") throw new Error(`run.json: ${name} must be a non-empty string.`);
  return value;
}

function positive(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw new Error(`run.json: ${name} must be a positive number.`);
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
    previewUrl: typeof c.previewUrl === "string" && c.previewUrl ? c.previewUrl : null,
    caps: { steps: positive(caps?.steps, "caps.steps"), minutes: positive(caps?.minutes, "caps.minutes") },
    ports: { start: positive(ports?.start, "ports.start"), end: positive(ports?.end, "ports.end") },
  };
}
