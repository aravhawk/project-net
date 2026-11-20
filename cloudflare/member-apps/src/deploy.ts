import { verifyBody, verifyToken } from "../../../lib/agents/signing";
import { appUrl, contentTypeFor } from "./serve";
import { isValidSlug } from "./slug";
import {
  appPrefix,
  ARTIFACT_NAME_PATTERN,
  artifactPrefix,
  json,
  listAll,
  liveKey,
  MAX_ARTIFACT_BYTES,
  MAX_FILE_BYTES,
  MAX_FILES,
  MAX_SOURCE_BYTES,
  MAX_TOTAL_BYTES,
  normalizePath,
  privatePrefix,
  problem,
  readLimited,
  sourceKey,
  tombstoneKey,
  VERSION_PATTERN,
  type Env,
  type LiveManifest,
} from "./types";

const MAX_SMALL_BODY_BYTES = 4 * 1024;
const DELETE_BATCH = 1000;

async function deleteKeys(env: Env, keys: string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += DELETE_BATCH) await env.APPS.delete(keys.slice(i, i + DELETE_BATCH));
}

async function liveManifest(env: Env, slug: string): Promise<Partial<LiveManifest> | null> {
  const live = await env.APPS.get(liveKey(slug));
  if (!live) return null;
  try {
    return JSON.parse(await live.text()) as Partial<LiveManifest>;
  } catch {
    return null;
  }
}

const isDeleted = async (env: Env, slug: string) => Boolean(await env.APPS.head(tombstoneKey(slug)));
const gone = () => problem(410, "app_deleted", "This app was deleted, so nothing more can be saved for it.");

/** Removes everything stored for an app except its tombstone: its files, saved source and Launch Kit artifacts. */
async function wipe(env: Env, slug: string): Promise<number> {
  const keys = [...(await listAll(env.APPS, appPrefix(slug))), ...(await listAll(env.APPS, privatePrefix(slug)))].map((o) => o.key);
  const artifacts = (await listAll(env.APPS, artifactPrefix(slug))).map((o) => o.key);
  await deleteKeys(env, [liveKey(slug), ...keys.filter((k) => k !== liveKey(slug)), ...artifacts]);
  return keys.length;
}

async function currentVersion(env: Env, slug: string): Promise<string | null> {
  const version = (await liveManifest(env, slug))?.version;
  return typeof version === "string" ? version : null;
}

/** Checks the bearer token (a deploy token, or also a source token where `readOnly` is set). A token for another app is a 403, a missing or bad one a 401. */
async function checkDeployToken(request: Request, env: Env, slug: string, readOnly = false): Promise<Response | null> {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "");
  const subject = match
    ? ((await verifyToken(env.AGENT_PROXY_SECRET, match[1], "deploy")) ?? (readOnly ? await verifyToken(env.AGENT_PROXY_SECRET, match[1], "source") : null))
    : null;
  if (!subject) return problem(401, "unauthorized", "The deploy token is missing, expired or not valid.");
  if (subject !== slug) return problem(403, "wrong_app", "This deploy token is for a different app.");
  return null;
}

async function upload(request: Request, env: Env, slug: string, version: string, path: string): Promise<Response> {
  const bytes = await readLimited(request, MAX_FILE_BYTES);
  if (!bytes) return problem(413, "file_too_large", `A file is at most ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
  if (await isDeleted(env, slug)) return gone();
  if (version === (await currentVersion(env, slug))) return problem(409, "version_live", "This version is already live. Upload a new version.");

  const key = `${appPrefix(slug)}${version}/${path}`;
  const others = (await listAll(env.APPS, `${appPrefix(slug)}${version}/`)).filter((o) => o.key !== key);
  if (others.length + 1 > MAX_FILES) return problem(413, "too_many_files", `A version holds at most ${MAX_FILES} files.`);
  const total = others.reduce((sum, o) => sum + o.size, 0) + bytes.byteLength;
  if (total > MAX_TOTAL_BYTES) return problem(413, "version_too_large", `A version is at most ${MAX_TOTAL_BYTES / 1024 / 1024} MB in total.`);

  await env.APPS.put(key, bytes.buffer as ArrayBuffer, { httpMetadata: { contentType: contentTypeFor(path) } });
  if (await isDeleted(env, slug)) {
    await env.APPS.delete(key);
    return gone();
  }
  return json(200, { ok: true, path, bytes: bytes.byteLength });
}

/**
 * Deletes what a version other than the new one, the one before it and the one live right now holds under a prefix. The
 * live version is read again after listing, because another commit can have gone live since this one did: it must never
 * lose its files or its source to a commit that was already past that point. A failure here only leaves old files behind.
 */
async function prune(env: Env, slug: string, prefix: string, version: string, previous: string | null): Promise<void> {
  const listed = await listAll(env.APPS, prefix);
  const keep = new Set([version, previous, await currentVersion(env, slug)]);
  const stale = listed.filter((o) => {
    const name = o.key.slice(prefix.length);
    return name !== "live.json" && !keep.has(name.split("/")[0]);
  });
  await deleteKeys(env, stale.map((o) => o.key));
}

async function commit(request: Request, env: Env, requestUrl: URL, slug: string, version: string): Promise<Response> {
  const raw = await readLimited(request, MAX_SMALL_BODY_BYTES);
  let files: unknown;
  let withSource = false;
  try {
    const body = raw ? (JSON.parse(new TextDecoder().decode(raw)) as { files?: unknown; source?: unknown }) : {};
    files = body.files;
    withSource = body.source === true;
  } catch {
    return problem(400, "invalid_body", "The body must be JSON like {\"files\": 12}.");
  }
  if (typeof files !== "number" || !Number.isInteger(files) || files < 1) {
    return problem(400, "invalid_body", "The body must be JSON like {\"files\": 12}.");
  }

  if (await isDeleted(env, slug)) return gone();
  const uploaded = await listAll(env.APPS, `${appPrefix(slug)}${version}/`);
  const bytes = uploaded.reduce((sum, o) => sum + o.size, 0);
  if (uploaded.length !== files) {
    return problem(409, "commit_mismatch", `The version holds ${uploaded.length} files but the commit names ${files}. Upload again, then commit.`);
  }
  if (uploaded.length > MAX_FILES || bytes > MAX_TOTAL_BYTES) return problem(413, "version_too_large", "The version is over the file or size limit.");

  if (withSource && !(await env.APPS.head(sourceKey(slug, version)))) {
    return problem(409, "source_missing", "No source is saved for this version. Save it with PUT /_source/<slug>/<version>, then commit.");
  }

  // Committing the version that is already live again (a client retrying after a lost answer) keeps its predecessor.
  const live = await liveManifest(env, slug);
  const carried = live?.version === version ? live.previous : live?.version;
  const previous = typeof carried === "string" ? carried : null;
  const manifest: LiveManifest = { version, ...(previous ? { previous } : {}), files, bytes, deployedAt: new Date().toISOString() };
  await env.APPS.put(liveKey(slug), JSON.stringify(manifest), { httpMetadata: { contentType: "application/json" } });
  if (await isDeleted(env, slug)) {
    await wipe(env, slug);
    return gone();
  }

  try {
    await prune(env, slug, appPrefix(slug), version, previous);
    await prune(env, slug, privatePrefix(slug), version, previous);
  } catch (err) {
    console.error("member-apps: pruning old versions failed", slug, err);
  }

  return json(200, { ok: true, version, files, bytes, url: appUrl(env, requestUrl, slug) });
}

async function unpublish(request: Request, env: Env, slug: string): Promise<Response> {
  const raw = await readLimited(request, MAX_SMALL_BODY_BYTES);
  if (!raw) return problem(413, "body_too_large", "The body is too large.");
  const body = new TextDecoder().decode(raw);
  const signed = await verifyBody(env.AGENT_PROXY_SECRET, body, {
    timestamp: request.headers.get("x-pn-timestamp"),
    signature: request.headers.get("x-pn-signature"),
  });
  if (!signed) return problem(401, "unauthorized", "The signature is missing, expired or not valid.");
  let named: unknown;
  try {
    named = (JSON.parse(body) as { slug?: unknown }).slug;
  } catch {
    named = undefined;
  }
  if (named !== slug) return problem(400, "invalid_body", "The signed body must be JSON naming the same slug.");

  // The tombstone goes first, so a writer that is mid-request either sees it or leaves something the listing below finds.
  await env.APPS.put(tombstoneKey(slug), new Date().toISOString(), { httpMetadata: { contentType: "text/plain" } });
  return json(200, { ok: true, deleted: await wipe(env, slug) });
}

/**
 * Routes the deploy API. `rest` is the URL path after "/_deploy/": "<slug>" for a delete, "<slug>/<version>/commit" for
 * a commit and "<slug>/<version>/<path>" for one file.
 */
export async function handleDeploy(request: Request, env: Env, requestUrl: URL, rest: string): Promise<Response> {
  const parts = rest.split("/");
  if (parts.length === 2 && parts[1] === "") parts.pop();
  const [slug, version, ...fileParts] = parts;
  if (!isValidSlug(slug)) return problem(400, "invalid_slug", "The slug is not allowed.");
  const route = parts.length === 1 ? "delete" : fileParts.length === 1 && fileParts[0] === "commit" ? "commit" : "upload";
  const method = { delete: "DELETE", commit: "POST", upload: "PUT" }[route];
  if (request.method !== method) return problem(405, "method_not_allowed", `Use ${method}.`, { allow: method });

  if (route === "delete") return unpublish(request, env, slug);

  const denied = await checkDeployToken(request, env, slug);
  if (denied) return denied;
  if (!VERSION_PATTERN.test(version)) return problem(400, "invalid_version", "The version is not allowed.");
  if (route === "commit") return commit(request, env, requestUrl, slug, version);

  const path = normalizePath(fileParts.join("/"));
  if (!path) return problem(400, "invalid_path", "The file path is empty or not allowed.");
  return upload(request, env, slug, version, path);
}

/**
 * The saved source of an app, kept per version so it is switched on together with the files it was built into.
 *
 * `PUT /_source/<slug>/<version>` stages the source of a version that is not live yet; the commit of that version (with
 * `source: true`) refuses to go live without it. `GET /_source/<slug>` reads the source of the version that is live now.
 * `PUT` takes the deploy token of the slug in the URL; `GET` takes it too, or a read-only source token of that slug. The runner
 * of an edit reads the source of the app it changes with a token for that app, and stages the new source with the token of the
 * app it publishes, which may be another slug (a remix reads the original with a source token, which cannot write).
 */
export async function handleSource(request: Request, env: Env, rest: string): Promise<Response> {
  const parts = rest.split("/");
  if (parts.length === 2 && parts[1] === "") parts.pop();
  const [slug, version] = parts;
  if (!isValidSlug(slug)) return problem(400, "invalid_slug", "The slug is not allowed.");
  if (parts.length > 2) return problem(404, "not_found", "There is nothing at this address.");
  const method = parts.length === 1 ? "GET" : "PUT";
  if (request.method !== method) return problem(405, "method_not_allowed", `Use ${method}.`, { allow: method });
  const denied = await checkDeployToken(request, env, slug, method === "GET");
  if (denied) return denied;

  if (method === "GET") {
    const live = await currentVersion(env, slug);
    const object = live ? await env.APPS.get(sourceKey(slug, live)) : null;
    if (!object) return problem(404, "no_source", "No source is saved for this app.");
    return new Response(object.body, { headers: { "content-type": "application/gzip", "content-length": String(object.size), "cache-control": "no-store" } });
  }

  if (!VERSION_PATTERN.test(version)) return problem(400, "invalid_version", "The version is not allowed.");
  if (await isDeleted(env, slug)) return gone();
  if (version === (await currentVersion(env, slug))) return problem(409, "version_live", "This version is already live. Save the source of a new version.");
  const bytes = await readLimited(request, MAX_SOURCE_BYTES);
  if (!bytes) return problem(413, "source_too_large", `The source is at most ${MAX_SOURCE_BYTES / 1024 / 1024} MB.`);
  if (bytes.byteLength < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) return problem(400, "invalid_body", "The body must be a .tar.gz file.");
  await env.APPS.put(sourceKey(slug, version), bytes.buffer as ArrayBuffer, { httpMetadata: { contentType: "application/gzip" } });
  if (await isDeleted(env, slug)) {
    await env.APPS.delete(sourceKey(slug, version));
    return gone();
  }
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}

/**
 * A file a run made for its member. `rest` is "<slug>/<name>". PUT and GET both take the deploy token of that slug: the
 * runner writes with its own, and the app reads with one it mints for the member's request. Stored privately and expired after 30 days, so nothing
 * that serves an app can reach it, and removed with the app.
 */
export async function handleArtifact(request: Request, env: Env, rest: string): Promise<Response> {
  const [slug, name, ...extra] = rest.split("/");
  if (!isValidSlug(slug)) return problem(400, "invalid_slug", "The slug is not allowed.");
  if (!name || extra.length > 0 || !ARTIFACT_NAME_PATTERN.test(name)) return problem(400, "invalid_name", "The file name is not allowed.");
  if (request.method !== "PUT" && request.method !== "GET") return problem(405, "method_not_allowed", "Use GET or PUT.", { allow: "GET, PUT" });
  const denied = await checkDeployToken(request, env, slug);
  if (denied) return denied;

  const key = `${artifactPrefix(slug)}${name}`;
  if (request.method === "GET") {
    const object = await env.APPS.get(key);
    if (!object) return problem(404, "no_artifact", "This file does not exist.");
    return new Response(object.body, { headers: { "content-type": contentTypeFor(name), "content-length": String(object.size), "cache-control": "no-store" } });
  }

  const bytes = await readLimited(request, MAX_ARTIFACT_BYTES);
  if (!bytes) return problem(413, "artifact_too_large", `A file is at most ${MAX_ARTIFACT_BYTES / 1024 / 1024} MB.`);
  await env.APPS.put(key, bytes.buffer as ArrayBuffer, { httpMetadata: { contentType: contentTypeFor(name) } });
  if (await isDeleted(env, slug)) {
    await env.APPS.delete(key);
    return gone();
  }
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}
