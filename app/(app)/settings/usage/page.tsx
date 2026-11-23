import type { Metadata } from "next";
import { PeakHours } from "@/components/agents/peak-hours";
import { LifetimeTokensSetting } from "@/components/agents/lifetime-tokens-setting";
import { RunRow } from "@/components/agents/run-row";
import { UsageMeter } from "@/components/agents/usage-meter";
import { SettingsSection } from "@/components/settings/section";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { formatPercent, formatTokens } from "@/lib/agents/format";
import { AGENT_LABEL } from "@/lib/agents/labels";
import { toMemberPct } from "@/lib/agents/ledger";
import { getUsageSummary } from "@/lib/agents/usage-summary";
import { shortTime } from "@/lib/format";

export const metadata: Metadata = { title: "Usage" };

export default async function UsagePage() {
  const viewer = await requireActiveMember();
  const { allowance, perAgent, recent, basisFor, lifetimeTokens, hideLifetimeTokens } = await getUsageSummary(await getDb(), viewer.id);
  const ofMonth = (pool: number) => toMemberPct(pool, allowance.totalPct);
  const weekUsed = ofMonth(allowance.weeklyUsedPct);
  const weekCap = ofMonth(allowance.weeklyCapPct);
  return (
    <div className="grid gap-12">
      <SettingsSection title="This month" description="What the builder agents have used of your allowance. It resets on the first of the month and does not carry over.">
        <div className="grid gap-4">
          <UsageMeter percentLeft={allowance.leftPct} resetsAt={allowance.resetsAt.toISOString()} />
          <p className="text-[14px] leading-relaxed text-ink-2">
            Each week may use up to {formatPercent(weekCap)} of your month. You have used {formatPercent(weekUsed)} in the last seven days
            {allowance.blocked === "week" && allowance.weeklyFreesAt ? `, so more frees up on ${allowance.weeklyFreesAt.toISOString().slice(0, 10)}` : ""}.
          </p>
        </div>
      </SettingsSection>

      <SettingsSection title="By agent" description="Where this month's usage went.">
        {perAgent.length === 0 ? (
          <p className="text-[15px] text-ink-2">Nothing used yet this month.</p>
        ) : (
          <ul className="divide-y divide-rule border-y border-rule">
            {perAgent.map((a) => (
              <li key={a.agent ?? "other"} className="flex items-baseline justify-between gap-4 py-3">
                <span className="text-[15px] text-ink">{a.agent ? AGENT_LABEL[a.agent] : "Other builds"}</span>
                <span className="type-meta">
                  {a.runs} {a.runs === 1 ? "run" : "runs"} · {formatPercent(ofMonth(a.usedPct))} of your month
                </span>
              </li>
            ))}
          </ul>
        )}
      </SettingsSection>

      <SettingsSection title="Run history" description="Your latest runs and what each one used.">
        {recent.length === 0 ? (
          <p className="text-[15px] text-ink-2">No runs yet. Builds you start appear here with the exact share of your month they used.</p>
        ) : (
          <div className="-mx-4 divide-y divide-rule border-y border-rule sm:-mx-6">
            {recent.map((run) => (
              <RunRow key={run.id} title={run.title ?? run.prompt} status={run.status} usagePct={run.usagePct > 0 ? toMemberPct(run.usagePct, basisFor(run.createdAt)) : null} timeLabel={shortTime(run.createdAt)} />
            ))}
          </div>
        )}
      </SettingsSection>

      <SettingsSection title="Peak hours" description="When builds cost the most.">
        <PeakHours />
      </SettingsSection>

      <SettingsSection
        title="Lifetime tokens"
        description={`${formatTokens(lifetimeTokens)} tokens built with, counted across every agent. Your profile shows the total unless you hide it.`}
      >
        <LifetimeTokensSetting hidden={hideLifetimeTokens} />
      </SettingsSection>
    </div>
  );
}
