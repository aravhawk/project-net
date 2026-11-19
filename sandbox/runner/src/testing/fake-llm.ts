import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

/** One scripted answer of the fake model. */
export type FakeTurn = {
  reasoning?: string;
  content?: string;
  toolCalls?: Array<{ name: string; args: Record<string, unknown> }>;
  /** Answers with this HTTP status and an OpenAI style error body instead of a stream. */
  status?: number;
  message?: string;
  /** Streamed non-stop for this long before the stream ends, to test the minute cap. */
  delayMs?: number;
};

export type RecordedRequest = { role: string; authorization: string | undefined; body: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

export type FakeLlm = {
  url: string;
  /** Requests seen, in order. */
  requests: RecordedRequest[];
  /** Turns not yet used, by role. */
  script: Record<string, Array<FakeTurn | ((request: RecordedRequest) => FakeTurn)>>;
  close(): Promise<void>;
};

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

const chunk = (model: string, delta: Record<string, unknown>, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: "chatcmpl-fake", object: "chat.completion.chunk", created: 1, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

/** Streams a turn in the OpenAI chat completions format, with usage in the last chunk. */
async function streamTurn(res: ServerResponse, model: string, turn: FakeTurn) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  res.write(chunk(model, { role: "assistant", content: "" }));
  if (turn.reasoning) {
    const mid = Math.ceil(turn.reasoning.length / 2);
    res.write(chunk(model, { reasoning_content: turn.reasoning.slice(0, mid) }));
    res.write(chunk(model, { reasoning_content: turn.reasoning.slice(mid) }));
  }
  if (turn.content) {
    const mid = Math.ceil(turn.content.length / 2);
    res.write(chunk(model, { content: turn.content.slice(0, mid) }));
    res.write(chunk(model, { content: turn.content.slice(mid) }));
  }
  for (const [index, call] of (turn.toolCalls ?? []).entries()) {
    const args = JSON.stringify(call.args);
    const mid = Math.ceil(args.length / 2);
    res.write(chunk(model, { tool_calls: [{ index, id: `call_${Math.random().toString(36).slice(2, 10)}`, type: "function", function: { name: call.name, arguments: args.slice(0, mid) } }] }));
    res.write(chunk(model, { tool_calls: [{ index, function: { arguments: args.slice(mid) } }] }));
  }
  if (turn.delayMs) await new Promise((r) => setTimeout(r, turn.delayMs));
  res.write(chunk(model, {}, turn.toolCalls?.length ? "tool_calls" : "stop"));
  res.write(`data: ${JSON.stringify({ id: "chatcmpl-fake", object: "chat.completion.chunk", created: 1, model, choices: [], usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 } })}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

/**
 * A stand-in for the LLM proxy's `POST /v1/chat/completions`: streams scripted turns for each role (the request's
 * `model`), or answers a request without `stream: true` with one JSON body, and answers 500 for a role with nothing left, so a runaway loop ends the test instead of hanging it.
 */
export async function startFakeLlm(handlers: { extra?: (req: IncomingMessage, body: Buffer, res: ServerResponse) => boolean | Promise<boolean> } = {}): Promise<FakeLlm> {
  const fake: FakeLlm = { url: "", requests: [], script: {}, close: async () => undefined };
  const server: Server = createServer(async (req, res) => {
    const body = await readBody(req);
    if (req.url === "/v1/chat/completions" && req.method === "POST") {
      const parsed = JSON.parse(body.toString("utf8"));
      const request: RecordedRequest = { role: parsed.model, authorization: req.headers.authorization, body: parsed };
      fake.requests.push(request);
      const next = fake.script[parsed.model]?.shift();
      if (!next) {
        res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: `No scripted turn left for ${parsed.model}.` } }));
        return;
      }
      const turn = typeof next === "function" ? next(request) : next;
      if (turn.status) {
        res.writeHead(turn.status, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: turn.message ?? "Refused.", type: "invalid_request_error" } }));
        return;
      }
      if (parsed.stream !== true) {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({ id: "chatcmpl-fake", object: "chat.completion", created: 1, model: parsed.model, choices: [{ index: 0, message: { role: "assistant", content: turn.content ?? "" }, finish_reason: "stop" }], usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 } }),
        );
        return;
      }
      await streamTurn(res, parsed.model, turn);
      return;
    }
    if (await handlers.extra?.(req, body, res)) return;
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (typeof address !== "object" || !address) throw new Error("The fake LLM did not bind.");
  fake.url = `http://127.0.0.1:${address.port}`;
  fake.close = () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
  return fake;
}
