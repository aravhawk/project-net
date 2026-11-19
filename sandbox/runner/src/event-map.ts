import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { AgentEvent, ToolKind } from "../../../lib/agents/events";
import { unifiedDiff } from "../../../lib/agents/replay/diff";
import { cleanCopy, clip } from "./copy";
import { LogBatcher } from "./log-batcher";

/** The part of a Pi session event this file reads. The real events are a wider union; unknown ones are ignored. */
export type PiEventLike = { type: string; [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

export type ToolInfo = { kind: ToolKind; label: string; detail?: string; verb: string; path?: string };

const MAX_OUTPUT_CHARS = 2000;
const MAX_ERROR_CHARS = 1000;
const MAX_PATCH_CHARS = 48 * 1024;
const MAX_CONTENT_CHARS = 32 * 1024;
const MAX_DIFF_LINES = 1500;
const MAX_LOG_PER_CALL = 64 * 1024;

const INSTALL = /(^|[\s;&|(])(npm|pnpm|yarn|bun)\s+(install|i|add|ci)(\s|$)/;

/** Where a tool call's path points, relative to the working directory when it is inside it. */
export function relativePath(cwd: string, value: string): string {
  const absolute = path.isAbsolute(value) ? value : path.join(cwd, value);
  const relative = path.relative(cwd, absolute);
  return relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? relative.split(path.sep).join("/") : value;
}

const firstLine = (text: string) => text.split("\n", 1)[0].trim();

/** Chooses the row kind, label, mono detail and status verb for a Pi tool call. */
export function classifyTool(name: string, args: Record<string, any> | undefined, cwd = process.cwd()): ToolInfo { // eslint-disable-line @typescript-eslint/no-explicit-any
  const input = args ?? {};
  const file = typeof input.path === "string" ? relativePath(cwd, input.path) : undefined;
  const base = file ? path.posix.basename(file) : "";
  switch (name) {
    case "write":
      return { kind: "write", label: `Write ${file ?? "a file"}`, detail: file, path: file, verb: `Writing ${base || "a file"}` };
    case "edit":
      return { kind: "edit", label: `Edit ${file ?? "a file"}`, detail: file, path: file, verb: `Editing ${base || "a file"}` };
    case "read":
      return { kind: "read", label: `Read ${file ?? "a file"}`, detail: file, path: file, verb: `Reading ${base || "a file"}` };
    case "ls":
      return { kind: "read", label: `List ${file ?? "the folder"}`, detail: file, verb: "Looking around" };
    case "grep":
      return { kind: "search", label: `Search for ${clip(String(input.pattern ?? "text"), 40)}`, detail: typeof input.pattern === "string" ? input.pattern : undefined, verb: "Searching the code" };
    case "find":
      return { kind: "search", label: "Find files", detail: typeof input.pattern === "string" ? input.pattern : undefined, verb: "Looking for files" };
    case "bash": {
      const command = typeof input.command === "string" ? input.command.trim() : "";
      const line = firstLine(command);
      if (INSTALL.test(command)) return { kind: "install", label: "Install packages", detail: clip(command, 300), verb: "Installing packages" };
      if (/^git\s/.test(command)) return { kind: "git", label: `Run ${clip(line, 50)}`, detail: clip(command, 300), verb: "Using git" };
      return { kind: "bash", label: `Run ${clip(line, 50) || "a command"}`, detail: clip(command, 300), verb: `Running ${clip(line, 30) || "a command"}` };
    }
    default:
      return { kind: "bash", label: `Use ${name}`, verb: `Using ${name}` };
  }
}

function resultText(result: any): string { // eslint-disable-line @typescript-eslint/no-explicit-any
  const parts: any[] = Array.isArray(result?.content) ? result.content : []; // eslint-disable-line @typescript-eslint/no-explicit-any
  return parts
    .filter((p) => p?.type === "text" && typeof p.text === "string")
    .map((p) => p.text)
    .join("\n");
}

/** The tail of a text, which is where a failing command says what went wrong. */
export function tail(text: string, max: number): string {
  return text.length <= max ? text : `...${text.slice(text.length - max)}`;
}

export type MapperOptions = {
  emit: (event: AgentEvent) => void;
  cwd: string;
  now?: () => number;
  /** Prefix for ids, so a second session (the rescue) never reuses an id of the first. */
  prefix?: string;
  /** Called when a tool call finishes, for the loop guard. `changed` is true when a write or edit succeeded. */
  onToolEnd?: (call: { name: string; args: unknown; isError: boolean; changed: boolean }) => void;
  /** Called when a tool call starts. */
  onToolStart?: (call: { name: string; args: unknown }) => void;
  /** Tools the mapper does not show as rows (the runner emits their events itself). */
  hidden?: readonly string[];
};

type OpenCall = { name: string; args: any; info: ToolInfo; before: string | null; startedAt: number; logged: string; logChars: number }; // eslint-disable-line @typescript-eslint/no-explicit-any

function readText(file: string): string | null {
  try {
    if (statSync(file).size > 2 * 1024 * 1024) return null;
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * Turns the events of a Pi session into AgentEvents: reasoning and message chunks, tool rows with a kind, label, detail,
 * duration, error and truncated output, `file` events with a real unified patch, and the output of a running command as
 * log events (at most one every 100 ms; the rest waits and is sent in the next one).
 */
export class PiEventMapper {
  private readonly now: () => number;
  private readonly prefix: string;
  private reasoningCount = 0;
  private messageCount = 0;
  private readonly reasoning = new Map<number, { id: string; startedAt: number }>();
  private readonly messages = new Map<number, string>();
  private readonly calls = new Map<string, OpenCall>();
  private lastVerb: string | null = null;
  private readonly logs: LogBatcher;

  constructor(private readonly o: MapperOptions) {
    this.now = o.now ?? Date.now;
    this.prefix = o.prefix ?? "";
    this.logs = new LogBatcher({ emit: o.emit, now: this.now });
  }

  private status(verb: string) {
    if (verb === this.lastVerb) return;
    this.lastVerb = verb;
    this.o.emit({ kind: "status", verb: cleanCopy(verb) });
  }

  /** Sets the status verb directly, for the runner's own stages. */
  setStatus(verb: string) {
    this.status(verb);
  }

  handle(event: PiEventLike): void {
    switch (event.type) {
      case "message_update":
        return this.onMessageUpdate(event.assistantMessageEvent);
      case "tool_execution_start":
        return this.onToolStart(event.toolCallId, event.toolName, event.args);
      case "tool_execution_update":
        return this.onToolUpdate(event.toolCallId, event.partialResult);
      case "tool_execution_end":
        return this.onToolEnd(event.toolCallId, event.toolName, event.result, Boolean(event.isError), event.durationMs);
      case "agent_end":
        return this.finish();
      default:
    }
  }

  /** Closes anything still open and sends what the log throttle is holding. Safe to call more than once. */
  finish(): void {
    this.logs.flush();
    for (const [index, block] of this.reasoning) {
      this.o.emit({ kind: "reasoning", id: block.id, text: "", done: true, ms: Math.max(0, this.now() - block.startedAt) });
      this.reasoning.delete(index);
    }
    for (const [index, id] of this.messages) {
      this.o.emit({ kind: "message", id, text: "", done: true });
      this.messages.delete(index);
    }
  }

  private onMessageUpdate(update: PiEventLike | undefined): void {
    if (!update) return;
    const index: number = update.contentIndex ?? 0;
    switch (update.type) {
      case "thinking_start": {
        const id = `${this.prefix}r${++this.reasoningCount}`;
        this.reasoning.set(index, { id, startedAt: this.now() });
        this.status("Thinking");
        return;
      }
      case "thinking_delta": {
        const block = this.reasoning.get(index) ?? this.openReasoning(index);
        if (update.delta) this.o.emit({ kind: "reasoning", id: block.id, text: update.delta });
        return;
      }
      case "thinking_end": {
        const block = this.reasoning.get(index);
        if (!block) return;
        this.reasoning.delete(index);
        this.o.emit({ kind: "reasoning", id: block.id, text: "", done: true, ms: Math.max(0, this.now() - block.startedAt) });
        return;
      }
      case "text_start":
        this.messages.set(index, `${this.prefix}m${++this.messageCount}`);
        return;
      case "text_delta": {
        let id = this.messages.get(index);
        if (!id) {
          id = `${this.prefix}m${++this.messageCount}`;
          this.messages.set(index, id);
        }
        const text = cleanCopy(String(update.delta ?? ""));
        if (text) this.o.emit({ kind: "message", id, text });
        return;
      }
      case "text_end": {
        const id = this.messages.get(index);
        if (!id) return;
        this.messages.delete(index);
        this.o.emit({ kind: "message", id, text: "", done: true });
        return;
      }
      default:
    }
  }

  private openReasoning(index: number) {
    const block = { id: `${this.prefix}r${++this.reasoningCount}`, startedAt: this.now() };
    this.reasoning.set(index, block);
    return block;
  }

  private onToolStart(callId: string, name: string, args: any): void { // eslint-disable-line @typescript-eslint/no-explicit-any
    this.o.onToolStart?.({ name, args });
    if (this.o.hidden?.includes(name)) return;
    const info = classifyTool(name, args, this.o.cwd);
    const before = info.kind === "write" || info.kind === "edit" ? (info.path ? readText(path.join(this.o.cwd, info.path)) : null) : null;
    this.calls.set(callId, { name, args, info, before, startedAt: this.now(), logged: "", logChars: 0 });
    this.status(info.verb);
    this.o.emit({ kind: "tool", callId, tool: info.kind, label: cleanCopy(info.label), detail: info.detail, state: "running" });
  }

  private onToolUpdate(callId: string, partial: any): void { // eslint-disable-line @typescript-eslint/no-explicit-any
    const call = this.calls.get(callId);
    if (!call || (call.info.kind !== "bash" && call.info.kind !== "install" && call.info.kind !== "git")) return;
    const text = resultText(partial);
    if (!text) return;
    let delta = text;
    if (text.startsWith(call.logged)) delta = text.slice(call.logged.length);
    else {
      for (let k = Math.min(call.logged.length, text.length); k > 0; k--) {
        if (call.logged.endsWith(text.slice(0, k))) {
          delta = text.slice(k);
          break;
        }
      }
    }
    call.logged = text;
    if (!delta) return;
    if (call.logChars >= MAX_LOG_PER_CALL) return;
    call.logChars += delta.length;
    this.logs.add(delta, callId);
  }

  private onToolEnd(callId: string, name: string, result: any, isError: boolean, durationMs: number | undefined): void { // eslint-disable-line @typescript-eslint/no-explicit-any
    const call = this.calls.get(callId);
    if (!call) {
      this.o.onToolEnd?.({ name, args: undefined, isError, changed: false });
      return;
    }
    this.calls.delete(callId);
    this.logs.flush();
    const { info } = call;
    const text = resultText(result);
    const elapsed = durationMs ?? Math.max(0, this.now() - call.startedAt);

    let changed = false;
    if (!isError && (info.kind === "write" || info.kind === "edit") && info.path) changed = this.emitFile(info.path, call.before);

    this.o.onToolEnd?.({ name, args: call.args, isError, changed });
    if (isError) {
      this.o.emit({ kind: "tool", callId, tool: info.kind, label: cleanCopy(info.label), detail: info.detail, state: "failed", durationMs: elapsed, error: tail(text || "The tool call failed.", MAX_ERROR_CHARS) });
      return;
    }
    const showsOutput = info.kind === "bash" || info.kind === "install" || info.kind === "git" || info.kind === "search";
    this.o.emit({
      kind: "tool",
      callId,
      tool: info.kind,
      label: cleanCopy(info.label),
      detail: info.detail,
      state: "done",
      durationMs: elapsed,
      ...(showsOutput && text ? { output: tail(text, MAX_OUTPUT_CHARS) } : {}),
    });
  }

  private emitFile(file: string, before: string | null): boolean {
    const after = readText(path.join(this.o.cwd, file));
    if (after === null) return false;
    if (before === after) return false;
    const big = (before ?? "").split("\n").length > MAX_DIFF_LINES || after.split("\n").length > MAX_DIFF_LINES;
    let additions: number;
    let deletions: number;
    let patch: string | undefined;
    if (big) {
      additions = after.split("\n").length;
      deletions = before === null ? 0 : before.split("\n").length;
    } else {
      const diff = unifiedDiff(file, before, after);
      additions = diff.additions;
      deletions = diff.deletions;
      patch = diff.patch && diff.patch.length <= MAX_PATCH_CHARS ? diff.patch : undefined;
    }
    this.o.emit({
      kind: "file",
      path: file,
      status: before === null ? "new" : "changed",
      additions,
      deletions,
      ...(patch ? { patch } : {}),
      ...(before === null && after.length <= MAX_CONTENT_CHARS ? { content: after } : {}),
    });
    return true;
  }
}
