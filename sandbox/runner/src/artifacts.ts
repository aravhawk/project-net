import { retryFetch } from "./http";

export const MAX_ARTIFACT_BYTES = 8 * 1024 * 1024;
export const ARTIFACT_NAME = /^[a-z0-9][a-z0-9._-]{0,59}$/;

export class ArtifactError extends Error {}

export type UploadArtifactOptions = {
  appsUrl: string;
  slug: string;
  token: string;
  name: string;
  bytes: Uint8Array;
  contentType?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

/** Stores a file a run made at `<appsUrl>/_artifact/<slug>/<name>`. The artifact event that names it is sent after this returns. */
export async function uploadArtifact(o: UploadArtifactOptions): Promise<void> {
  if (!ARTIFACT_NAME.test(o.name)) throw new ArtifactError(`The file name ${o.name} is not allowed.`);
  if (o.bytes.byteLength > MAX_ARTIFACT_BYTES) throw new ArtifactError(`${o.name} is over 8 MB.`);
  let res: Response;
  try {
    res = await retryFetch(
      `${o.appsUrl}/_artifact/${o.slug}/${o.name}`,
      { method: "PUT", headers: { authorization: `Bearer ${o.token}`, ...(o.contentType ? { "content-type": o.contentType } : {}) }, body: new Uint8Array(o.bytes) },
      { fetch: o.fetch, sleep: o.sleep },
    );
  } catch {
    throw new ArtifactError(`Saving ${o.name} failed because the connection dropped.`);
  }
  if (!res.ok) throw new ArtifactError(`Saving ${o.name} failed (${res.status}).`);
}
