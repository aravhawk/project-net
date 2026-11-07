import type { ModerationResult } from "./provider";

export type UploadPurposeKind = "avatar" | "cover" | "inline";
export type Verdict = {
  status: "approved" | "held" | "rejected";
  /** Categories that drove a hold or rejection, highest score first. */
  reasons: { category: string; score: number }[];
  /** "critical" when any sexual/minors signal is present. Audited with extra severity. */
  severity: "none" | "elevated" | "critical";
};

type Band = { hold: number; reject: number };

/** Avatars and covers sit in front of everyone, so they use the strictest bands (SPEC 5.2.5). */
const STRICT: Record<string, Band> = {
  sexual: { hold: 0.2, reject: 0.6 },
  "violence/graphic": { hold: 0.2, reject: 0.6 },
  "self-harm": { hold: 0.2, reject: 0.6 },
  hate: { hold: 0.2, reject: 0.6 },
  harassment: { hold: 0.5, reject: 0.9 },
};
const STANDARD: Record<string, Band> = {
  sexual: { hold: 0.4, reject: 0.85 },
  "violence/graphic": { hold: 0.4, reject: 0.85 },
  "self-harm": { hold: 0.4, reject: 0.85 },
  hate: { hold: 0.4, reject: 0.85 },
  harassment: { hold: 0.6, reject: 0.95 },
};

/** Any score at or above this on a sexual/minors category rejects, for every purpose. */
export const MINORS_TRIVIAL = 0.01;

/** Map a provider category (including sub-categories like "hate/threatening") to its rule family. */
function family(category: string): string | null {
  if (category.startsWith("sexual/minors")) return "sexual/minors";
  for (const f of ["sexual", "violence/graphic", "self-harm", "hate", "harassment"]) {
    if (category === f || category.startsWith(`${f}/`)) return f;
  }
  return null;
}

export function classify(result: ModerationResult, purpose: UploadPurposeKind): Verdict {
  if (result.override) {
    return { status: result.override === "approve" ? "approved" : "held", reasons: [], severity: "none" };
  }
  const bands = purpose === "inline" ? STANDARD : STRICT;
  const hits: { category: string; score: number; level: "hold" | "reject" }[] = [];
  let minors = 0;
  for (const [category, score] of Object.entries(result.categories)) {
    const f = family(category);
    if (!f || !Number.isFinite(score)) continue;
    if (f === "sexual/minors") {
      minors = Math.max(minors, score);
      if (score >= MINORS_TRIVIAL) hits.push({ category, score, level: "reject" });
      continue;
    }
    const band = bands[f];
    if (score >= band.reject) hits.push({ category, score, level: "reject" });
    else if (score >= band.hold) hits.push({ category, score, level: "hold" });
  }
  hits.sort((a, b) => b.score - a.score);
  const reasons = hits.map(({ category, score }) => ({ category, score }));
  const severity = minors >= MINORS_TRIVIAL ? "critical" : hits.some((h) => h.level === "reject") ? "elevated" : "none";
  if (hits.some((h) => h.level === "reject")) return { status: "rejected", reasons, severity };
  if (hits.length > 0 || result.flagged) return { status: "held", reasons, severity };
  return { status: "approved", reasons, severity: "none" };
}

/** Text helper: block only unmistakably severe text, queue the middle band for review. */
export type TextVerdict = { action: "allow" | "review" | "block"; reasons: { category: string; score: number }[] };

export function classifyText(result: ModerationResult): TextVerdict {
  if (result.override) return { action: result.override === "approve" ? "allow" : "review", reasons: [] };
  const reasons: TextVerdict["reasons"] = [];
  let block = false;
  let review = result.flagged;
  for (const [category, score] of Object.entries(result.categories)) {
    const f = family(category);
    if (!f) continue;
    if (f === "sexual/minors" && score >= MINORS_TRIVIAL) block = true;
    else if (f === "hate" && category.includes("threatening") && score >= 0.9) block = true;
    else if (f !== "sexual/minors" && score >= 0.5) review = true;
    else continue;
    reasons.push({ category, score });
  }
  reasons.sort((a, b) => b.score - a.score);
  return { action: block ? "block" : review ? "review" : "allow", reasons };
}
