import type { Config } from "@netlify/functions";
import { triggerCron } from "../cron";

/** Daily at 14:00 UTC: one email digest per member with unread, un-emailed notifications. */
const runDigest = async () => {
  await triggerCron("/api/cron/digest");
};

export default runDigest;

export const config: Config = {
  schedule: "0 14 * * *",
};
