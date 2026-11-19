import { describe, expect, it } from "vitest";
import { MONTHLY_BONUS_CAP_PCT, allocateBonuses, nextBoundary, ordinal, phaseOf, rankEntries, WINNER_BONUS_PCT } from "./weekend-rules";

const d = (iso: string) => new Date(iso);
const w = { startsAt: d("2026-11-20T18:00:00Z"), endsAt: d("2026-11-22T18:00:00Z"), votingEndsAt: d("2026-11-24T18:00:00Z") };

describe("phaseOf", () => {
  it("moves through upcoming, building, voting and closed at the exact times", () => {
    expect(phaseOf(w, d("2026-11-20T17:59:59Z"))).toBe("upcoming");
    expect(phaseOf(w, d("2026-11-20T18:00:00Z"))).toBe("building");
    expect(phaseOf(w, d("2026-11-22T17:59:59Z"))).toBe("building");
    expect(phaseOf(w, d("2026-11-22T18:00:00Z"))).toBe("voting");
    expect(phaseOf(w, d("2026-11-24T18:00:00Z"))).toBe("closed");
  });

  it("counts down to the next boundary, and to nothing once closed", () => {
    expect(nextBoundary(w, d("2026-11-19T00:00:00Z"))).toEqual({ label: "Building starts", at: w.startsAt });
    expect(nextBoundary(w, d("2026-11-21T00:00:00Z"))).toEqual({ label: "Building ends", at: w.endsAt });
    expect(nextBoundary(w, d("2026-11-23T00:00:00Z"))).toEqual({ label: "Voting ends", at: w.votingEndsAt });
    expect(nextBoundary(w, d("2026-12-01T00:00:00Z"))).toBeNull();
  });
});

describe("rankEntries", () => {
  const c = (entryId: string, signals: number, at: string) => ({ entryId, signals, submittedAt: d(at) });

  it("takes the top three with at least one Signal, most first", () => {
    const ranked = rankEntries([c("a", 2, "2026-11-21T10:00:00Z"), c("b", 9, "2026-11-21T11:00:00Z"), c("c", 0, "2026-11-21T09:00:00Z"), c("d", 5, "2026-11-21T12:00:00Z"), c("e", 3, "2026-11-21T13:00:00Z")]);
    expect(ranked.map((r) => [r.rank, r.entryId])).toEqual([[1, "b"], [2, "d"], [3, "e"]]);
  });

  it("breaks a tie for the entry that was submitted first, then the lower id", () => {
    const ranked = rankEntries([c("z", 4, "2026-11-21T10:00:00Z"), c("y", 4, "2026-11-21T09:00:00Z"), c("b", 4, "2026-11-21T10:00:00Z")]);
    expect(ranked.map((r) => r.entryId)).toEqual(["y", "b", "z"]);
  });

  it("gives nothing when nobody got a Signal", () => {
    expect(rankEntries([c("a", 0, "2026-11-21T10:00:00Z")])).toEqual([]);
  });
});

describe("allocateBonuses", () => {
  it("pays each member of each team the full amount while the cap has room", () => {
    expect(allocateBonuses([1, 2, 1], 0)).toEqual([...WINNER_BONUS_PCT]);
  });

  it("shares what is left of the cap evenly across the team that crosses it, and pays later teams nothing", () => {
    const left = 0.7;
    const got = allocateBonuses([2, 1, 1], MONTHLY_BONUS_CAP_PCT - left);
    expect(got[0]).toBe(0.35);
    expect(got[1]).toBe(0);
    expect(got[2]).toBe(0);
    expect(got[0] * 2 + got[1] + got[2]).toBeLessThanOrEqual(left);
  });

  it("pays nothing once the month's cap is spent", () => {
    expect(allocateBonuses([1, 1, 1], MONTHLY_BONUS_CAP_PCT)).toEqual([0, 0, 0]);
    expect(allocateBonuses([1, 1, 1], MONTHLY_BONUS_CAP_PCT + 3)).toEqual([0, 0, 0]);
  });

  it("never pays more than the cap in total", () => {
    for (const granted of [0, 1.234, 4.2, 4.99]) {
      const sizes = [4, 4, 4];
      const total = allocateBonuses(sizes, granted).reduce((sum, b, i) => sum + b * sizes[i], 0);
      expect(total).toBeLessThanOrEqual(Math.max(0, MONTHLY_BONUS_CAP_PCT - granted) + 1e-9);
    }
  });
});

describe("ordinal", () => {
  it("names the first three places in words", () => {
    expect([ordinal(1), ordinal(2), ordinal(3)]).toEqual(["first", "second", "third"]);
  });
});
