import { readFile } from "node:fs/promises";
import { listFiles } from "./deploy";

/** An address that starts with one slash: in a page, a link, script, image or stylesheet, or in a stylesheet, a url(). */
const HTML_ROOT_ADDRESS = /\b(?:src|href|poster|srcset|data-src)\s*=\s*["']\s*\/(?!\/)/gi;
const CSS_ROOT_ADDRESS = /url\(\s*["']?\s*\/(?!\/)/gi;
const MAX_SCANNED_BYTES = 2 * 1024 * 1024;

/**
 * An app is served from its own folder (<host>/<slug>/ in path mode) and its preview from the root of the sandbox's host,
 * so every address in the built pages and stylesheets has to be relative. A default Vite build writes `/assets/...`, which
 * resolves to the wrong place in path mode and answers 404. Returns the files of `dir` that hold such an address.
 */
export async function findRootAddresses(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const file of await listFiles(dir)) {
    const pattern = /\.html?$/i.test(file.path) ? HTML_ROOT_ADDRESS : /\.css$/i.test(file.path) ? CSS_ROOT_ADDRESS : null;
    if (!pattern || file.bytes > MAX_SCANNED_BYTES) continue;
    pattern.lastIndex = 0;
    if (pattern.test(await readFile(file.absolute, "utf8"))) found.push(file.path);
  }
  return found;
}

/** What the build loop is told when `findRootAddresses` found some. */
export function rootAddressProblem(files: string[], outputDir: string): string {
  return `The build finished, but ${files.slice(0, 5).join(", ")} in ${outputDir} point${files.length === 1 ? "s" : ""} to files with an address that starts with a slash, like /assets/app.js. The app is served from its own folder, not from the root of a domain, so those files would not be found. Every address in the built files must be relative, like ./assets/app.js. With Vite, set base: "./" in vite.config and build again; in a plain page, drop the leading slash.`;
}
