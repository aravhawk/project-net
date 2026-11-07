import "server-only";
import dns from "node:dns";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { domainToASCII } from "node:url";
import zlib from "node:zlib";
import type { IncomingMessage } from "node:http";

/**
 * SSRF-safe outbound HTTPS for domain verification.
 *
 *  - https only, port 443 only, no credentials in the URL
 *  - hostname must be a syntactically valid public DNS name (no IP literals, no internal suffixes)
 *  - the name is resolved by us and every address must be public; the socket then connects to that
 *    exact validated address (so DNS rebinding between check and connect cannot redirect us), while TLS
 *    still validates the certificate for the hostname
 *  - redirects are followed manually, only to the same host (or its www/apex twin), and re-validated
 *  - 5s overall deadline, hard cap on bytes read (also applied after decompression)
 */

export class SafeFetchError extends Error {
  constructor(
    public code: "invalid_url" | "blocked_address" | "dns" | "timeout" | "http" | "redirect" | "network",
    message?: string,
  ) {
    super(message ?? code);
    this.name = "SafeFetchError";
  }
}

// ---------------------------------------------------------------- address policy
// Separate lists: Node's BlockList compares IPv4 addresses as IPv4-mapped IPv6, so one list with ::ffff:0:0/96 would match everything.
const blocked4 = new BlockList();
const blocked6 = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blocked4.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["::ffff:0:0", 96], // IPv4-mapped
  ["64:ff9b::", 96], // NAT64
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 23], // Teredo, benchmarking, ORCHID, protocol assignments
  ["2001:db8::", 32],
  ["2002::", 16], // 6to4
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link local
  ["fec0::", 10],
  ["ff00::", 8], // multicast
] as const) {
  blocked6.addSubnet(net, prefix, "ipv6");
}

/** True only for globally routable unicast addresses. */
export function isPublicAddress(address: string): boolean {
  if (address.includes("%")) return false;
  const family = isIP(address);
  if (family === 0) return false;
  return family === 4 ? !blocked4.check(address, "ipv4") : !blocked6.check(address, "ipv6");
}

// ---------------------------------------------------------------- hostname policy
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
const INTERNAL_SUFFIXES = [
  "localhost", "local", "internal", "lan", "home", "corp", "intranet", "private", "test", "example", "invalid",
  "onion", "arpa", "localdomain", "home.arpa",
];
/** Shared-hosting suffixes: a member may claim a subdomain, never the suffix itself. */
const SHARED_SUFFIXES = new Set([
  "github.io", "vercel.app", "netlify.app", "pages.dev", "herokuapp.com", "blogspot.com", "wordpress.com",
  "web.app", "firebaseapp.com", "workers.dev", "onrender.com", "fly.dev", "co.uk", "com.au", "co.jp", "co.in",
]);

/** Valid, public DNS hostname in lowercase ASCII (punycode for IDNs), or null. */
export function normalizeHostname(input: string): string | null {
  let host = input.trim().toLowerCase().replace(/\.$/, "");
  if (!host || host.length > 253) return null;
  host = domainToASCII(host);
  if (!host || host.length > 253 || isIP(host) !== 0) return null;
  const labels = host.split(".");
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l)) || !TLD.test(labels[labels.length - 1])) return null;
  if (INTERNAL_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`))) return null;
  if (SHARED_SUFFIXES.has(host)) return null;
  return host;
}

/**
 * Parse what a member typed ("Ada.dev", "https://www.ada.dev/about") into a canonical claim domain:
 * lowercase, ASCII, no scheme/path/port/leading "www.". Returns null when it is not a valid public domain.
 */
export function normalizeDomain(input: string): string | null {
  let s = input.trim();
  if (!s || s.length > 300) return null;
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  s = s.split(/[/?#]/)[0] ?? "";
  if (s.includes("@") || s.includes(":") || /\s/.test(s)) return null;
  const host = normalizeHostname(s.replace(/^www\./i, ""));
  return host;
}

// ---------------------------------------------------------------- resolution
type LookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const defaultLookup: LookupFn = (hostname) => dns.promises.lookup(hostname, { all: true, verbatim: true });
let lookupImpl: LookupFn = defaultLookup;

/** Test seam: replace DNS resolution. */
export function __setLookupForTests(fn: LookupFn | null) {
  lookupImpl = fn ?? defaultLookup;
}

async function resolvePublic(hostname: string): Promise<{ address: string; family: 4 | 6 }> {
  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupImpl(hostname);
  } catch {
    throw new SafeFetchError("dns", "Could not resolve host");
  }
  if (records.length === 0) throw new SafeFetchError("dns", "No addresses");
  // Every address must be public: a mixed answer is a sign of rebinding or split-horizon tricks.
  if (!records.every((r) => isPublicAddress(r.address))) throw new SafeFetchError("blocked_address");
  const first = records[0];
  return { address: first.address, family: first.family === 6 ? 6 : 4 };
}

// ---------------------------------------------------------------- fetch
export type SafeFetchOptions = {
  maxBytes: number;
  timeoutMs?: number;
  maxRedirects?: number;
  accept?: string;
};
export type SafeFetchResult = { status: number; url: string; contentType: string; body: string; truncated: boolean };

const stripWww = (h: string) => h.replace(/^www\./, "");

function validateUrl(url: URL) {
  if (url.protocol !== "https:") throw new SafeFetchError("invalid_url", "https only");
  if (url.username || url.password) throw new SafeFetchError("invalid_url", "credentials not allowed");
  if (url.port && url.port !== "443") throw new SafeFetchError("invalid_url", "port not allowed");
  if (normalizeHostname(url.hostname) !== url.hostname.toLowerCase()) throw new SafeFetchError("invalid_url", "bad host");
}

function decoder(res: IncomingMessage): NodeJS.ReadableStream {
  switch ((res.headers["content-encoding"] ?? "").toLowerCase().trim()) {
    case "gzip":
    case "x-gzip":
      return res.pipe(zlib.createGunzip());
    case "deflate":
      return res.pipe(zlib.createInflate());
    case "br":
      return res.pipe(zlib.createBrotliDecompress());
    default:
      return res;
  }
}

function singleRequest(
  url: URL,
  target: { address: string; family: 4 | 6 },
  opts: Required<Pick<SafeFetchOptions, "maxBytes" | "accept">>,
  signal: AbortSignal,
): Promise<{ status: number; location: string | null; contentType: string; body: Buffer; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        protocol: "https:",
        host: url.hostname,
        port: 443,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        servername: url.hostname,
        headers: {
          Host: url.hostname,
          Accept: opts.accept,
          "Accept-Encoding": "identity",
          "User-Agent": "ProjectNetworkVerifier/1.0",
        },
        // Connect to the address we already validated, not to whatever DNS says now.
        lookup: (_host, options, cb) => {
          const family = target.family;
          if ((options as { all?: boolean }).all) {
            (cb as unknown as (e: null, a: Array<{ address: string; family: number }>) => void)(null, [
              { address: target.address, family },
            ]);
          } else {
            cb(null, target.address, family);
          }
        },
        signal,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = typeof res.headers.location === "string" ? res.headers.location : null;
        const contentType = String(res.headers["content-type"] ?? "");
        if (status >= 300 && status < 400) {
          res.resume();
          resolve({ status, location, contentType, body: Buffer.alloc(0), truncated: false });
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        let truncated = false;
        const stream = decoder(res);
        stream.on("data", (chunk: Buffer) => {
          if (truncated) return;
          const room = opts.maxBytes - total;
          if (chunk.length >= room) {
            chunks.push(chunk.subarray(0, room));
            total += room;
            truncated = true;
            req.destroy();
            resolve({ status, location, contentType, body: Buffer.concat(chunks), truncated });
          } else {
            chunks.push(chunk);
            total += chunk.length;
          }
        });
        stream.on("end", () => resolve({ status, location, contentType, body: Buffer.concat(chunks), truncated }));
        stream.on("error", () => {
          if (!truncated) reject(new SafeFetchError("network"));
        });
      },
    );
    req.on("error", (err) => {
      if (signal.aborted) reject(new SafeFetchError("timeout"));
      else reject(err instanceof SafeFetchError ? err : new SafeFetchError("network"));
    });
    req.end();
  });
}

export async function safeFetchText(rawUrl: string, options: SafeFetchOptions): Promise<SafeFetchResult> {
  const maxRedirects = options.maxRedirects ?? 3;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 5000);
  try {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new SafeFetchError("invalid_url");
    }
    const originHost = url.hostname.toLowerCase();
    for (let hop = 0; hop <= maxRedirects; hop++) {
      validateUrl(url);
      const target = await resolvePublic(url.hostname);
      const res = await singleRequest(
        url,
        target,
        { maxBytes: options.maxBytes, accept: options.accept ?? "text/plain, text/html;q=0.8, */*;q=0.1" },
        controller.signal,
      );
      if (res.status >= 300 && res.status < 400) {
        if (!res.location) throw new SafeFetchError("redirect", "Redirect without location");
        let next: URL;
        try {
          next = new URL(res.location, url);
        } catch {
          throw new SafeFetchError("redirect");
        }
        if (stripWww(next.hostname.toLowerCase()) !== stripWww(originHost)) {
          throw new SafeFetchError("redirect", "Redirect to another host");
        }
        url = next;
        continue;
      }
      return {
        status: res.status,
        url: url.toString(),
        contentType: res.contentType,
        body: res.body.toString("utf8"),
        truncated: res.truncated,
      };
    }
    throw new SafeFetchError("redirect", "Too many redirects");
  } catch (err) {
    if (controller.signal.aborted) throw new SafeFetchError("timeout");
    throw err instanceof SafeFetchError ? err : new SafeFetchError("network");
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- DNS TXT
let txtImpl: (name: string) => Promise<string[][]> = async (name) => {
  const resolver = new dns.promises.Resolver({ timeout: 3000, tries: 1 });
  return resolver.resolveTxt(name);
};

/** Test seam: replace TXT resolution. */
export function __setTxtForTests(fn: ((name: string) => Promise<string[][]>) | null) {
  txtImpl =
    fn ??
    (async (name) => {
      const resolver = new dns.promises.Resolver({ timeout: 3000, tries: 1 });
      return resolver.resolveTxt(name);
    });
}

/** TXT records for a validated name, each record's chunks joined. Empty on NXDOMAIN, no data, or timeout. */
export async function resolveTxtRecords(name: string): Promise<string[]> {
  if (!normalizeHostname(name.replace(/^_[a-z0-9-]+\./, ""))) return [];
  try {
    return (await txtImpl(name)).map((chunks) => chunks.join(""));
  } catch {
    return [];
  }
}
