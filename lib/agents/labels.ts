import type { AgentRun } from "@/lib/db/schema";

/** What members call each agent. Client safe (type import only). */
export const AGENT_LABEL: Record<AgentRun["agent"], string> = {
  ship_it: "Ship It",
  remix: "Remix",
  launch_kit: "Launch Kit",
  portfolio: "Portfolio",
  weekend_recap: "Weekend recaps",
};
