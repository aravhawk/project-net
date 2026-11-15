import type { Config } from "@netlify/functions";
import { triggerCron } from "../cron";

/** Every 10 minutes: retries held uploads, expires invitations, purges accounts past their grace period. */
const runMaintenance = async () => {
  await triggerCron("/api/cron/maintenance");
};

export default runMaintenance;

export const config: Config = {
  schedule: "*/10 * * * *",
};
