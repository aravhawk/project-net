import { describe, expect, it } from "vitest";
import { parseFacts } from "./facts";

describe("parseFacts", () => {
  it("reads the facts the read step wrote", () => {
    const facts = parseFacts(
      JSON.stringify({ name: "study-timer", purpose: "A timer that nags you off your phone.", languages: ["TypeScript", "CSS"], install: "npm install", run: "npm start", webApp: true, port: 3000, commands: [{ command: "npm test", what: "runs the tests" }, { command: "", what: "nothing" }] }),
    );
    expect(facts).toEqual({ name: "study-timer", purpose: "A timer that nags you off your phone.", languages: ["TypeScript", "CSS"], install: "npm install", run: "npm start", webApp: true, port: 3000, commands: [{ command: "npm test", what: "runs the tests" }] });
  });

  it("fills what is missing with safe defaults, and takes webApp only when it is true", () => {
    expect(parseFacts('{"name":"x","purpose":"Does x.","webApp":"yes","port":99999}')).toEqual({ name: "x", purpose: "Does x.", languages: [], install: null, run: null, webApp: false, port: null, commands: [] });
  });

  it.each([
    ["text that is not JSON", "nope", /not valid JSON/],
    ["an array", "[]", /not an object/],
    ["no name", '{"purpose":"p"}', /no name or purpose/],
    ["no purpose", '{"name":"n"}', /no name or purpose/],
  ])("refuses %s", (_name, raw, message) => {
    expect(() => parseFacts(raw)).toThrow(message);
  });
});
