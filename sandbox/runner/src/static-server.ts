import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { contentTypeFor } from "../../../cloudflare/member-apps/src/serve";

export type StaticServer = { port: number; url: string; close: () => Promise<void> };

/**
 * Serves a build directory the way the apps Worker does: an exact file, a folder's index.html, and for a path with no
 * extension the root index.html, so a single page app routes on the client. Used for the preview and the screenshot.
 * A file is served only when it is a regular file whose real path (links resolved) is inside the directory's real path,
 * so a link left in the build can never expose anything else on the machine.
 */
export async function startStaticServer(dir: string, port: number, host = "0.0.0.0"): Promise<StaticServer> {
  const root = path.resolve(dir);
  const realRoot = await realpath(root);
  const server: Server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const decoded = decodeURIComponent(url.pathname);
      const wanted = path.resolve(root, `.${decoded}`);
      if (wanted !== root && !wanted.startsWith(`${root}${path.sep}`)) {
        res.writeHead(403).end();
        return;
      }
      const candidates = decoded.endsWith("/") ? [path.join(wanted, "index.html")] : [wanted, path.join(wanted, "index.html")];
      if (!path.extname(decoded)) candidates.push(path.join(root, "index.html"));
      for (const candidate of candidates) {
        const real = await realpath(candidate).catch(() => null);
        if (!real || (real !== realRoot && !real.startsWith(`${realRoot}${path.sep}`))) continue;
        const info = await stat(real).catch(() => null);
        if (!info?.isFile()) continue;
        res.writeHead(200, { "content-type": contentTypeFor(candidate), "cache-control": "no-store" });
        createReadStream(real).pipe(res);
        return;
      }
      res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
    } catch {
      res.writeHead(400).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  const bound = typeof address === "object" && address ? address.port : port;
  return {
    port: bound,
    url: `http://127.0.0.1:${bound}/`,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
