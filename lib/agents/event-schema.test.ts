import { describe, expect, it } from "vitest";
import { agentEventSchema } from "./event-schema";

describe("event links", () => {
  it.each([
    { kind: "preview", url: "https://3000-abc.e2b.app/" },
    { kind: "screenshot", url: "https://apps.example/shot.png" },
    { kind: "done", liveUrl: "https://study.example.com/", repoUrl: "https://github.com/pn/study" },
  ])("accepts https links in a %j event", (event) => {
    expect(agentEventSchema.safeParse(event).success).toBe(true);
  });

  it.each(["javascript:alert(1)", "data:text/html,<script>1</script>", "file:///etc/passwd", "http://apps.example/", "/relative/path"])(
    "refuses %s in every link field",
    (url) => {
      expect(agentEventSchema.safeParse({ kind: "preview", url }).success).toBe(false);
      expect(agentEventSchema.safeParse({ kind: "screenshot", url }).success).toBe(false);
      expect(agentEventSchema.safeParse({ kind: "done", liveUrl: url }).success).toBe(false);
      expect(agentEventSchema.safeParse({ kind: "done", repoUrl: url }).success).toBe(false);
    },
  );
});
