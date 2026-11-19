import { FakeR2 } from "../../../../cloudflare/member-apps/src/fake-r2";
import worker from "../../../../cloudflare/member-apps/src/index";
import type { AgentEvent } from "../../../../lib/agents/events";
import { startFakeLlm, type FakeLlm } from "./fake-llm";

export const SECRET = "e2e-secret";

export type World = {
  llm: FakeLlm;
  bucket: FakeR2;
  batches: Array<{ auth: string | undefined; events: AgentEvent[] }>;
  /** Uploads and event batches in the order they arrived, to check that a file is stored before the event that names it. */
  timeline: Array<{ kind: "put"; name: string } | { kind: "events"; events: AgentEvent[] }>;
  origin: string;
  events: () => AgentEvent[];
  close: () => Promise<void>;
};

/** One local server standing in for the LLM proxy (chat completions and events) and the apps Worker (its real handler, on a fake R2). */
export async function startWorld(): Promise<World> {
  const bucket = new FakeR2();
  const batches: World["batches"] = [];
  const timeline: World["timeline"] = [];
  let origin = "";
  const llm = await startFakeLlm({
    extra: async (req, body, res) => {
      if (req.url === "/events" && req.method === "POST") {
        const events = JSON.parse(body.toString("utf8")).events as AgentEvent[];
        batches.push({ auth: req.headers.authorization, events });
        timeline.push({ kind: "events", events });
        res.writeHead(204).end();
        return true;
      }
      const put = /^\/_artifact\/[^/]+\/([^/]+)$/.exec(req.url ?? "");
      if (put && req.method === "PUT") timeline.push({ kind: "put", name: put[1] });
      const env = { APPS: bucket, APPS_MODE: "path", PN_APP_URL: "https://app.test/", AGENT_PROXY_SECRET: SECRET };
      const request = new Request(`${origin}${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body: req.method === "GET" || req.method === "HEAD" ? undefined : new Uint8Array(body) });
      const response = await worker.fetch(request, env);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
      return true;
    },
  });
  origin = llm.url;
  return { llm, bucket, batches, timeline, origin, events: () => batches.flatMap((b) => b.events), close: llm.close };
}
