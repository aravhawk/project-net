import { describe, expect, it } from "vitest";
import { draftKey } from "./draft-storage";

const RUN = "7c0b25a8-1111-4222-8333-444455556666";
const OTHER = "9d1c36b9-2222-4333-8444-555566667777";

describe("draftKey", () => {
  it("gives a project made from a build its own draft, apart from the plain project draft", () => {
    const plain = draftKey("u1", "project", "");
    expect(draftKey("u1", "project", "", RUN)).not.toBe(plain);
    expect(draftKey("u1", "project", "", RUN)).not.toBe(draftKey("u1", "project", "", OTHER));
    expect(draftKey("u1", "project", "", RUN)).toBe(draftKey("u1", "project", "", RUN));
    expect(plain).toBe("pn:draft:v2:u1:project");
  });

  it("keeps drafts apart per member, and per project for updates", () => {
    expect(draftKey("u1", "project", "")).not.toBe(draftKey("u2", "project", ""));
    expect(draftKey("u1", "update", "p1")).toBe("pn:draft:v2:u1:update:p1");
    expect(draftKey("u1", "note", "", RUN)).toBe("pn:draft:v2:u1:note");
  });
});
