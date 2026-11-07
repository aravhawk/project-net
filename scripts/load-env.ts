import Module from "node:module";
import path from "node:path";

/**
 * First import of every script.
 *
 * 1. Loads .env.local then .env (existing process.env values win) before any app module reads configuration.
 * 2. Lets app modules that start with `import "server-only"` load outside Next.js. That package throws unless the
 *    "react-server" condition is set, and setting the condition breaks React for the rest of the import graph, so the
 *    package is swapped for an empty module here instead. Scripts run as CommonJS under tsx, so patching the CJS
 *    resolver is enough. Never import this from application code.
 */
for (const file of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(file);
  } catch {
    // The file is optional.
  }
}

const resolver = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string };
const original = resolver._resolveFilename;
const empty = path.join(__dirname, "lib", "empty.cjs");
resolver._resolveFilename = function patched(this: unknown, request: string, ...rest: unknown[]) {
  return request === "server-only" ? empty : original.call(this, request, ...rest);
};
