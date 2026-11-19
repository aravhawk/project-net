import { readFile } from "node:fs/promises";
import path from "node:path";
import { clip } from "./copy";

/** What the read step learned about the project. Everything later is written from this and from the files. */
export type Facts = {
  name: string;
  purpose: string;
  languages: string[];
  install: string | null;
  run: string | null;
  webApp: boolean;
  port: number | null;
  commands: Array<{ command: string; what: string }>;
};

export const FACTS_FILE = ".pn/facts.json";

const str = (value: unknown, max: number) => (typeof value === "string" ? clip(value.replace(/\s+/g, " ").trim(), max) : "");

/** Checks the text of `.pn/facts.json`. Throws a plain sentence when it cannot be used. */
export function parseFacts(raw: string): Facts {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error("facts.json is not valid JSON.");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("facts.json is not an object.");
  const f = value as Record<string, unknown>;
  const name = str(f.name, 120);
  const purpose = str(f.purpose, 400);
  if (!name || !purpose) throw new Error("facts.json has no name or purpose.");
  const port = typeof f.port === "number" && Number.isInteger(f.port) && f.port > 0 && f.port < 65536 ? f.port : null;
  const commands = (Array.isArray(f.commands) ? f.commands : [])
    .map((c) => ({ command: str((c as { command?: unknown })?.command, 200), what: str((c as { what?: unknown })?.what, 200) }))
    .filter((c) => c.command)
    .slice(0, 20);
  return {
    name,
    purpose,
    languages: (Array.isArray(f.languages) ? f.languages : []).map((l) => str(l, 40)).filter(Boolean).slice(0, 8),
    install: str(f.install, 300) || null,
    run: str(f.run, 300) || null,
    webApp: f.webApp === true,
    port,
    commands,
  };
}

export async function readFacts(repoDir: string): Promise<Facts> {
  return parseFacts(await readFile(path.join(repoDir, FACTS_FILE), "utf8"));
}
