import type { PiEventLike } from "./event-map";
import type { PiRole } from "./pi";

/** The part of a Pi session the runner uses. The real `AgentSession` fits; tests pass a scripted one. */
export type SessionLike = {
  subscribe(listener: (event: PiEventLike) => void): () => void;
  prompt(text: string): Promise<void>;
  abort(): Promise<void>;
};

export type SessionHandle = {
  session: SessionLike;
  /** The last assistant message's text and, when the model call failed, its error. */
  lastOutcome(): { text: string; error?: string };
  dispose(): Promise<void>;
};

export type SessionRequest = {
  role: PiRole;
  systemPrompt: string;
  /** Pi tool names to allow. Empty for none. */
  tools: string[];
  /** Adds the complete_step tool; the function marks the step and answers with what the model should hear. */
  completeStep?: (stepId: string) => string;
};

export type CreateSession = (request: SessionRequest) => Promise<SessionHandle>;
