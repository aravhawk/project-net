import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../../../lib/agents/events";
import { scrubEvent, scrubText, secretForms } from "./scrub";

const TOKEN = "ghs_1234567890abcdefTOKEN1";

describe("scrubText", () => {
  it("removes the token in every form git or a URL could carry it", () => {
    const basic = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");
    const text = `remote: https://x-access-token:${TOKEN}@github.com/o/n.git; Authorization: Basic ${basic}; q=${encodeURIComponent(TOKEN)}; raw ${TOKEN}`;
    const out = scrubText(text, [TOKEN]);
    expect(out).not.toContain(TOKEN);
    expect(out).not.toContain(basic);
    expect(out).toContain("remote: https://x-access-token:[removed]@github.com/o/n.git");
  });

  it("removes the basic auth form without its padding", () => {
    const unpadded = secretForms(TOKEN).find((f) => !f.endsWith("=") && f !== TOKEN && f.length > TOKEN.length)!;
    expect(unpadded).toBeDefined();
    expect(scrubText(`header ${unpadded}`, [TOKEN])).toBe("header [removed]");
  });

  it("leaves text alone when there is nothing to remove, and ignores secrets too short to tell apart from words", () => {
    expect(scrubText("clean text", [TOKEN])).toBe("clean text");
    expect(scrubText("the cat", ["cat"])).toBe("the cat");
    expect(scrubText("a", [])).toBe("a");
  });
});

describe("scrubEvent", () => {
  it("cleans every text field of every kind of event, nested ones included", () => {
    const events: AgentEvent[] = [
      { kind: "tool", callId: "1", tool: "bash", label: `Run echo ${TOKEN}`, detail: `echo ${TOKEN}`, state: "failed", error: `bad ${TOKEN}`, output: TOKEN },
      { kind: "file", path: "a.txt", status: "new", additions: 1, deletions: 0, patch: `+${TOKEN}`, content: TOKEN },
      { kind: "log", stream: "stdout", text: TOKEN },
      { kind: "artifact", type: "readme", name: "readme.md", text: `# t\n${TOKEN}` },
      { kind: "done", summary: `Made ${TOKEN}` },
    ];
    expect(JSON.stringify(events.map((e) => scrubEvent(e, [TOKEN])))).not.toContain(TOKEN);
  });

  it("keeps numbers, booleans and the shape of the event", () => {
    const event: AgentEvent = { kind: "artifact", type: "gif", name: "demo.gif", bytes: 12, width: 800, height: 500 };
    expect(scrubEvent(event, [TOKEN])).toEqual(event);
  });
});
