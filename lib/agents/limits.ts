/**
 * Numbers that define the shared usage pool and how runs are scheduled (docs/agents.md sections 1, 3 and 7). No imports,
 * so client components can read them. Percentages are shares of the whole OpenCode Go pool unless a name says otherwise.
 */

/** One OpenCode Go plan is one pool. A member's month is this share of it, and 10 percent stays in reserve. */
export const MEMBER_MONTHLY_PCT = 2.25;
export const RESERVE_PCT = 10;
/**
 * The most that base monthly grants may add up to in one month: the pool less the reserve that funds Build Weekend rewards.
 * A member whose first spend of a month would push the granted total past this gets what is left, possibly nothing
 * (lib/agents/ledger.ts), so the reserve is never spent as ordinary allowance. 40 members at 2.25 fill it exactly.
 */
export const POOL_BASE_LIMIT_PCT = 100 - RESERVE_PCT;
/**
 * What one model call is assumed able to cost, in pool percent, only to bound how many calls may be in flight when a member
 * is near a cap (`authorizeRequest`). It is never debited: the ledger only ever holds what Go reports.
 */
export const CALL_EXPOSURE_PCT = 0.02;
/** An authorization counts toward in-flight exposure for this long, in case its report never comes. */
export const AUTHORIZATION_EXPOSURE_MS = 10 * 60 * 1000;
/** How long an authorization keeps its run's owner and agent, so a usage report that arrives after the build was deleted (or after an outage) is still charged. */
export const AUTHORIZATION_RETENTION_DAYS = 14;
/** Half the monthly share, matching Go's own weekly limit. A rolling seven days. */
export const MEMBER_WEEKLY_PCT = MEMBER_MONTHLY_PCT / 2;
/** New runs queue while the pool used more than this in the last five hours (Go itself stops at 20). */
export const POOL_WINDOW_LIMIT_PCT = 16;
export const POOL_WINDOW_HOURS = 5;

/** Below this share of their month left, the meter turns to the danger tint. */
export const LOW_USAGE_LEFT_PCT = 10;

export const MAX_ACTIVE_RUNS_PER_MEMBER = 2;
export const PROMPT_MAX_CHARS = 2000;

export function isLaunchKitArtifactName(name: string): boolean {
  return name === "demo.gif" || name === "cover-1.png" || name === "cover-2.png" || name === "chart.png";
}

/** E2B Hobby: ten sandboxes at once, an hour each. Two runs may share one (docs/agents.md 7b). */
export const MAX_SANDBOXES = 10;
export const MAX_TENANTS_PER_SANDBOX = 2;
export const SANDBOX_LIFETIME_MS = 60 * 60 * 1000;
export const MIN_JOIN_REMAINING_MS = 25 * 60 * 1000;
/** The run token outlives the longest run (Ship It, 20 minutes) with room for one retry. */
export const RUN_TOKEN_TTL_SECONDS = 70 * 60;
/** A run is failed this long after its step cap minutes (scheduler.ts `runDeadlineMinutes`), and its deploy token expires this long after that. */
export const RUN_DEADLINE_GRACE_MINUTES = 5;
export const DEPLOY_TOKEN_GRACE_MINUTES = 5;

export type StepCap = { steps: number; minutes: number };
/** Step and time caps per kind of job (docs/agents.md section 3). */
export const STEP_CAPS = {
  ship_it: { steps: 120, minutes: 20 },
  edit: { steps: 40, minutes: 8 },
  remix: { steps: 80, minutes: 15 },
  launch_kit: { steps: 60, minutes: 10 },
  portfolio: { steps: 2, minutes: 5 },
} as const satisfies Record<string, StepCap>;

/** The step cap of a run (docs/agents.md section 3), or null for kinds that have none here. */
export function stepCapFor(run: { agent: string; parentRunId: string | null }): number | null {
  if (run.agent === "ship_it") return (run.parentRunId ? STEP_CAPS.edit : STEP_CAPS.ship_it).steps;
  if (run.agent === "remix") return STEP_CAPS.remix.steps;
  if (run.agent === "launch_kit") return STEP_CAPS.launch_kit.steps;
  return null;
}

/** What one run may store. A run past either is failed, so a runaway or hostile runner cannot fill the table, the replay stream or the account export. */
export const MAX_EVENTS_PER_RUN = 5000;
export const MAX_EVENT_BYTES_PER_RUN = 20 * 1024 * 1024;

/** Used for queue estimates until real runs exist. */
export const DEFAULT_RUN_MINUTES = 8;

/** What a run is said to use, in percent of the member's own month, until real data replaces it (docs/agents.md 1). */
export const DEFAULT_ESTIMATES = {
  ship_it: { low: 3, high: 6 },
  remix: { low: 2, high: 4 },
  launch_kit: { low: 2, high: 5 },
  portfolio: { low: 1, high: 2 },
  weekend_recap: { low: 1, high: 2 },
} as const;
