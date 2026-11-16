import { describe, expect, it } from "vitest";
import { bugReportDefaults } from "./prefill";
import { BUG_DETAILS_MAX, BUG_SUMMARY_MAX, BUG_WHERE_MAX } from "./limits";
import { VERIFY_ERRORS } from "@/lib/identity/verify-errors";

describe("bugReportDefaults", () => {
  it("fills the form from a known code and provider", () => {
    const d = bugReportDefaults({ error: "V110", provider: "github" });
    expect(d?.summary).toBe("GitHub connection failed (V110)");
    expect(d?.details).toContain("error V110");
    expect(d?.where).toBe("Settings and Identity, error V110");
  });

  it("stays inside the form's limits for every code", () => {
    for (const e of Object.values(VERIFY_ERRORS)) {
      for (const provider of ["github", "orcid"]) {
        const d = bugReportDefaults({ error: e.code, provider })!;
        expect(d.summary.length).toBeLessThanOrEqual(BUG_SUMMARY_MAX);
        expect(d.details.length).toBeLessThanOrEqual(BUG_DETAILS_MAX);
        expect(d.where.length).toBeLessThanOrEqual(BUG_WHERE_MAX);
      }
    }
  });

  it("ignores anything it does not recognise, so a crafted link cannot write the report", () => {
    expect(bugReportDefaults({ error: "V999", provider: "github" })).toBeNull();
    expect(bugReportDefaults({ error: "V110", provider: "<b>x</b>" })).toBeNull();
    expect(bugReportDefaults({ error: "Send money to me", provider: "orcid" })).toBeNull();
    expect(bugReportDefaults({})).toBeNull();
  });
});
