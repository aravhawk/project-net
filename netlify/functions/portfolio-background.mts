import type { Config } from "@netlify/functions";
import { relayPortfolio } from "../../lib/agents/portfolio-relay";

/** Background function: Netlify answers 202 at once and lets this run for up to 15 minutes. The work is in lib/agents/portfolio-relay.ts. */
export default relayPortfolio;

export const config: Config = { background: true };
