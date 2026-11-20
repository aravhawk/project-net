import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createAgentSession,
  createExtensionRuntime,
  defineTool,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type ResourceLoader,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { GO_MAX_TOKENS, type Role } from "../../../lib/agents/models";
import type { CreateSession, SessionHandle } from "./session";

/** The roles the runner asks for. The proxy maps each to a real model, so no provider model is named here. */
const PI_ROLES = ["plan", "build", "read", "write", "rescue"] as const satisfies readonly Role[];
export type PiRole = (typeof PI_ROLES)[number];

export const PN_PROVIDER = "pn";
const CONTEXT_WINDOW = 128_000;

export type PnSessionOptions = {
  proxyUrl: string;
  token: string;
  role: PiRole;
  cwd: string;
  systemPrompt: string;
  /** Names of the built in Pi tools to allow. Empty means the model gets no tools at all. */
  tools: string[];
  /** Adds the `complete_step` tool. The function marks the step and returns what the model is told; it throws for an unknown id. */
  completeStep?: (stepId: string) => string;
};

/** A resource loader that finds nothing on disk, so no skill, extension or AGENTS.md of the tenant's changes the agent. */
function isolatedLoader(systemPrompt: string): ResourceLoader {
  return {
    getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => systemPrompt,
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  };
}

/**
 * A Pi session whose only model provider is the PN LLM proxy: an OpenAI compatible endpoint at `<proxyUrl>/v1` that takes
 * the run token as its key and whose model ids are the role names. Pi's bash, read, write and edit tools run in `cwd`.
 * Nothing is read from or written to the home directory: the agent directory is a scratch folder.
 */
export async function createPnSession(o: PnSessionOptions): Promise<SessionHandle> {
  const agentDir = await mkdtemp(path.join(tmpdir(), "pn-pi-"));
  const modelRuntime = await ModelRuntime.create({ authPath: path.join(agentDir, "auth.json"), modelsPath: null, refreshOnCreate: false });
  modelRuntime.registerProvider(PN_PROVIDER, {
    name: "Project Net",
    baseUrl: `${o.proxyUrl}/v1`,
    apiKey: o.token,
    api: "openai-completions",
    models: PI_ROLES.map((id) => ({
      id,
      name: id,
      reasoning: true,
      input: ["text"] as ("text" | "image")[],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: CONTEXT_WINDOW,
      maxTokens: GO_MAX_TOKENS,
      compat: { supportsStore: false, supportsDeveloperRole: false, maxTokensField: "max_tokens" as const },
    })),
  });
  const model = modelRuntime.getModel(PN_PROVIDER, o.role);
  if (!model) throw new Error(`The ${o.role} model is not registered.`);

  const completeStep = o.completeStep;
  const customTools = completeStep
    ? [
        defineTool({
          name: "complete_step",
          label: "Complete step",
          description: "Mark a step of the plan as finished. Call it with the step's id as soon as the step is done.",
          promptSnippet: "complete_step: mark a plan step as finished",
          parameters: Type.Object({ stepId: Type.String({ description: "The id of the finished step, such as s1" }) }),
          execute: async (_callId, params) => ({ content: [{ type: "text" as const, text: completeStep(params.stepId) }], details: undefined }),
        }),
      ]
    : undefined;

  const { session } = await createAgentSession({
    cwd: o.cwd,
    agentDir,
    modelRuntime,
    model,
    thinkingLevel: "high",
    resourceLoader: isolatedLoader(o.systemPrompt),
    sessionManager: SessionManager.inMemory(o.cwd),
    settingsManager: SettingsManager.inMemory({ retry: { enabled: true, maxRetries: 2 } }),
    tools: completeStep ? [...o.tools, "complete_step"] : o.tools,
    customTools,
  });
  return {
    session,
    lastOutcome: () => lastAssistantOutcome(session),
    dispose: async () => {
      session.dispose();
      await rm(agentDir, { recursive: true, force: true });
    },
  };
}

/** What a finished prompt left behind: the last assistant message's text and, when the model call failed, why. */
export function lastAssistantOutcome(session: AgentSession): { text: string; error?: string; stopReason?: string } {
  const messages = session.messages as Array<{ role: string; content?: unknown; stopReason?: string; errorMessage?: string }>;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "assistant") continue;
    const parts = Array.isArray(m.content) ? (m.content as Array<{ type: string; text?: string }>) : [];
    const text = parts.filter((p) => p.type === "text").map((p) => p.text ?? "").join("");
    return { text, error: m.stopReason === "error" || m.stopReason === "aborted" ? (m.errorMessage ?? m.stopReason) : undefined, stopReason: m.stopReason };
  }
  return { text: "" };
}

/** Binds the proxy address, the run token and the working directory, so callers ask only for a role and a prompt. */
export function makeCreateSession(base: { proxyUrl: string; token: string; cwd: string }): CreateSession {
  return (request) => createPnSession({ ...base, ...request });
}
