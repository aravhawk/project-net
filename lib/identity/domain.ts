import "server-only";
import { randomBytes } from "node:crypto";
import { resolveTxtRecords, safeFetchText, SafeFetchError } from "./safe-fetch";

/** Domain ownership proof (SPEC §3.1): a DNS TXT record, or a file under /.well-known. */
export const DNS_LABEL = "_theprojectz";
export const WELL_KNOWN_PATH = "/.well-known/theprojectz-verify.txt";

export function newClaimToken(): string {
  return randomBytes(16).toString("hex");
}

export function claimValue(token: string): string {
  return `pn-verify=${token}`;
}

export function claimInstructions(domain: string, token: string) {
  return {
    dnsName: `${DNS_LABEL}.${domain}`,
    dnsType: "TXT" as const,
    dnsValue: claimValue(token),
    fileUrl: `https://${domain}${WELL_KNOWN_PATH}`,
    fileBody: claimValue(token),
  };
}

export type OwnershipResult =
  | { ok: true; method: "dns" | "well-known" }
  | { ok: false; reason: "not_found" | "unreachable" };

/** Whitespace-delimited exact match, so a longer token or prefix never counts. */
function containsClaim(text: string, token: string): boolean {
  const wanted = claimValue(token);
  return text.split(/\s+/).some((w) => w === wanted);
}

export async function checkDomainOwnership(domain: string, token: string): Promise<OwnershipResult> {
  const records = await resolveTxtRecords(`${DNS_LABEL}.${domain}`);
  if (records.some((r) => containsClaim(r, token))) return { ok: true, method: "dns" };

  let reachable = false;
  for (const host of [domain, `www.${domain}`]) {
    try {
      const res = await safeFetchText(`https://${host}${WELL_KNOWN_PATH}`, {
        maxBytes: 64 * 1024,
        timeoutMs: 5000,
        maxRedirects: 2,
        accept: "text/plain, */*;q=0.1",
      });
      reachable = true;
      if (res.status === 200 && containsClaim(res.body, token)) return { ok: true, method: "well-known" };
    } catch (err) {
      if (!(err instanceof SafeFetchError)) throw err;
    }
  }
  return { ok: false, reason: reachable ? "not_found" : "unreachable" };
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

/** Visible text of an HTML page, roughly: no scripts, styles or tags, common entities decoded. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|template)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#?\w+);/g, (m, e: string) => {
      if (e in ENTITIES) return ENTITIES[e];
      const code = e.startsWith("#x") ? parseInt(e.slice(2), 16) : e.startsWith("#") ? parseInt(e.slice(1), 10) : NaN;
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : " ";
    })
    .replace(/\s+/g, " ")
    .trim();
}

/** Homepage text for name matching (512 KB cap, same SSRF protections). Null when unavailable. */
export async function fetchHomepageText(domain: string): Promise<string | null> {
  for (const host of [domain, `www.${domain}`]) {
    try {
      const res = await safeFetchText(`https://${host}/`, {
        maxBytes: 512 * 1024,
        timeoutMs: 5000,
        maxRedirects: 3,
        accept: "text/html, text/plain;q=0.8, */*;q=0.1",
      });
      if (res.status === 200 && /html|text/i.test(res.contentType || "text/html")) return htmlToText(res.body);
    } catch (err) {
      if (!(err instanceof SafeFetchError)) throw err;
    }
  }
  return null;
}
