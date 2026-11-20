import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { Page, PageHeader } from "@/components/shell/page";
import { Lab } from "./lab";

export const metadata: Metadata = { title: "Agent interface lab" };

/** Development only: every state of every agent interface component on one page, for review. */
export default function AgentLabPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Page wide>
      <PageHeader
        title="Agent interface lab"
        description="Every state of the build agent components, with the same code the run page uses. Only available in development."
      />
      <Lab />
    </Page>
  );
}
