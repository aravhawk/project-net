/**
 * The rules of a Build Weekend that do not touch the database: its phases, who wins, and how much extra usage the winners
 * get from the reserve. Pure and import-free so client components and tests can use it (docs/agents.md section 0 and 1).
 */

export const ROOM_MAX_MEMBERS = 4;
export const THEME_MIN_CHARS = 3;
export const THEME_MAX_CHARS = 80;
export const BRIEF_MAX_CHARS = 600;
export const ROOM_NAME_MIN_CHARS = 2;
export const ROOM_NAME_MAX_CHARS = 40;
/** Voting stays open at most this long after building ends. */
export const MAX_VOTING_DAYS = 7;

/** Extra usage for each member of the first, second and third place team, in percent of the whole pool (a member's month is 2.25). */
export const WINNER_BONUS_PCT = [0.5, 0.3, 0.2] as const;
/** The most extra usage all weekends together may hand out in one month: half of the 10 percent reserve. */
export const MONTHLY_BONUS_CAP_PCT = 5;

export type WeekendTimes = { startsAt: Date; endsAt: Date; votingEndsAt: Date };
export type WeekendPhase = "upcoming" | "building" | "voting" | "closed";

export function phaseOf(w: WeekendTimes, now: Date): WeekendPhase {
  const t = now.getTime();
  if (t < w.startsAt.getTime()) return "upcoming";
  if (t < w.endsAt.getTime()) return "building";
  if (t < w.votingEndsAt.getTime()) return "voting";
  return "closed";
}

export const PHASE_LABEL: Record<WeekendPhase, string> = {
  upcoming: "Starts soon",
  building: "Building",
  voting: "Voting",
  closed: "Closed",
};

/** What the clock beside a phase counts down to: the start, the end of building, or the end of voting. */
export function nextBoundary(w: WeekendTimes, now: Date): { label: string; at: Date } | null {
  switch (phaseOf(w, now)) {
    case "upcoming":
      return { label: "Building starts", at: w.startsAt };
    case "building":
      return { label: "Building ends", at: w.endsAt };
    case "voting":
      return { label: "Voting ends", at: w.votingEndsAt };
    case "closed":
      return null;
  }
}

export type Candidate = { entryId: string; signals: number; submittedAt: Date };
export type Ranked = Candidate & { rank: number };

/** The top three entries with at least one Signal, most Signals first; a tie goes to the entry submitted first, then to the lower id. */
export function rankEntries(candidates: Candidate[]): Ranked[] {
  return candidates
    .filter((c) => c.signals >= 1)
    .sort((a, b) => b.signals - a.signals || a.submittedAt.getTime() - b.submittedAt.getTime() || a.entryId.localeCompare(b.entryId))
    .slice(0, WINNER_BONUS_PCT.length)
    .map((c, i) => ({ ...c, rank: i + 1 }));
}

/**
 * The extra usage each member of each winning team gets, in order of rank. A team with several members is paid for each,
 * so the monthly cap is spent on everyone; once the cap runs out the last teams get what is left, shared evenly, and
 * later teams get nothing. Amounts are rounded down to six places, the precision the ledger keeps.
 */
export function allocateBonuses(teamSizes: number[], alreadyGrantedPct: number): number[] {
  let remaining = Math.max(0, MONTHLY_BONUS_CAP_PCT - alreadyGrantedPct);
  const floor6 = (n: number) => Math.floor(n * 1e6) / 1e6;
  return teamSizes.map((size, i) => {
    const wanted = WINNER_BONUS_PCT[i] ?? 0;
    const each = floor6(Math.min(wanted, remaining / Math.max(1, size)));
    remaining = Math.max(0, remaining - each * size);
    return each;
  });
}

export const ordinal = (rank: number) => (rank === 1 ? "first" : rank === 2 ? "second" : rank === 3 ? "third" : rank + "th");
