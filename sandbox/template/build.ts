import { existsSync } from "node:fs";
import path from "node:path";
import { Template, defaultBuildLogger } from "e2b";
import { DEFAULT_E2B_TEMPLATE } from "../../lib/agents/sandbox/e2b";
import { PN_RUNNER_DIST, template } from "./template";

async function main() {
  const apiKey = process.env.E2B_API_KEY;
  if (!apiKey) throw new Error("Set E2B_API_KEY to build the template.");

  if (!existsSync(path.resolve(__dirname, "..", PN_RUNNER_DIST))) {
    throw new Error("The runner is not built. Run: pnpm --dir sandbox/runner install --frozen-lockfile && pnpm --dir sandbox/runner build");
  }

  const name = process.env.E2B_TEMPLATE || DEFAULT_E2B_TEMPLATE;
  const info = await Template.build(template, name, {
    apiKey,
    cpuCount: 2,
    memoryMB: 4096,
    onBuildLogs: defaultBuildLogger(),
  });
  console.log(`Built template ${info.name} (${info.templateId}), build ${info.buildId}.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
