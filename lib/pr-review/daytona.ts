import { Daytona, Image } from "@daytona/sdk";

/**
 * Daytona builds this image once and reuses it as a snapshot, so only the first review after a change here waits for
 * the install. The sandbox can reach only Morph, holds no GitHub credential and is deleted when the review ends (the
 * TTL is a backstop for a function that dies first).
 */
const image = Image.base("node:24-slim").runCommands("npm install -g opencode-ai@1.19.6");

export function createSandbox(apiKey: string): Promise<Awaited<ReturnType<Daytona["create"]>>> {
  return new Daytona({ apiKey }).create(
    {
      image,
      ephemeral: true,
      autoStopInterval: 30,
      ttlMinutes: 30,
      domainAllowList: "api.morphllm.com",
      labels: { purpose: "pr-review" },
    },
    { timeout: 600 },
  );
}
