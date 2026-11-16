import type { Metadata } from "next";
import { headers } from "next/headers";
import { AuthFrame, AuthHeading } from "@/components/auth/frame";
import { Basics } from "@/components/auth/basics";
import { StepProgress } from "@/components/auth/step-progress";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { memberNo } from "@/lib/format";
import { getSlotSummary } from "@/lib/invites/slots";

export const metadata: Metadata = { title: "The basics" };

const STEPS = ["You", "Verify", "Spaces", "Basics"];

/** Last step of onboarding, and reachable later from the account menu: the network's few ideas, shown live. */
export default async function WelcomePage() {
  const viewer = await requireActiveMember();
  const slots = await getSlotSummary(await getDb(), viewer.id);
  const mac = /Mac|iPhone|iPad/i.test((await headers()).get("user-agent") ?? "");
  return (
    <AuthFrame line={`Welcome, ${viewer.legalName.split(/\s+/)[0]}.`} width="wide">
      <StepProgress steps={STEPS} current={3} className="mb-10" />
      <AuthHeading title="How it works here" eyebrow={`Member ${memberNo(viewer.memberNo)}`} />
      <Basics slots={slots.unlimited ? null : slots.cap} shortcut={mac ? ["⌘", "K"] : ["Ctrl", "K"]} />
    </AuthFrame>
  );
}
