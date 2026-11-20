/** Why a run could not go on, for callers that handle one kind differently: a spent allowance, a cap, a loop, or a model error. */
export type FailureReason = "usage" | "cap" | "stuck" | "model";

/** A run that cannot go on. `message` is shown to the member as it is, so it is a plain sentence. */
export class RunFailure extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly reason?: FailureReason,
  ) {
    super(message);
    this.name = "RunFailure";
  }
}

/** What the member is told about the app when a run stops early: nothing was published, or the live app is untouched. */
export const untouched = (mode: "build" | "edit") => (mode === "edit" ? "the live app was not changed" : "nothing was published");

/**
 * Turns the error text Pi keeps for a failed model call (`<status>: <body>`) into a failure. The proxy answers 402 when the
 * member's usage is spent, which is final; anything else is a service problem that a retry may get past.
 */
export function modelFailure(errorMessage: string, mode: "build" | "edit"): RunFailure {
  if (/^\s*402\b/.test(errorMessage)) {
    return new RunFailure(`Your usage is spent for now, so the build stopped and ${untouched(mode)}. Check Usage in Settings to see when it comes back.`, false, "usage");
  }
  return new RunFailure(`The model service had a problem and the build stopped, and ${untouched(mode)}. Try again in a few minutes.`, true, "model");
}

/** An optional output that cannot be made. The message says why in a few words, which the summary of the run repeats. */
export class Skip extends Error {}
