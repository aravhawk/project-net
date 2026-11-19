import { describe, expect, it } from "vitest";
import { memberEnv } from "./env";

describe("memberEnv", () => {
  const secretEnv = {
    PATH: "/usr/bin",
    HOME: "/home/user",
    LANG: "C.UTF-8",
    TERM: "xterm",
    NODE_ENV: "production",
    PN_RUN_TOKEN: "v1.run.secret",
    GITHUB_TOKEN: "ghs_secret",
    AWS_SECRET_ACCESS_KEY: "aws",
    NODE_OPTIONS: "--require /tmp/evil.js",
    GIT_CONFIG_VALUE_0: "Authorization: Basic abc",
  };

  it("keeps only the allowlisted variables and drops every secret", () => {
    const env = memberEnv({ PORT: "3000", PN_DEMO_URL: "http://127.0.0.1:3000/" }, secretEnv);
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/home/user", LANG: "C.UTF-8", TERM: "xterm", NODE_ENV: "production", PORT: "3000", PN_DEMO_URL: "http://127.0.0.1:3000/" });
    expect(JSON.stringify(env)).not.toMatch(/secret|ghs_|Basic|evil/);
  });

  it("leaves out a base variable that is not set and an extra that is undefined", () => {
    expect(memberEnv({ PORT: undefined }, { PATH: "/bin" })).toEqual({ PATH: "/bin" });
  });

  it("adds the browser settings only for the script that asks for them", () => {
    expect(memberEnv({ PN_PLAYWRIGHT: "/usr/lib/node_modules/playwright/index.js", PLAYWRIGHT_BROWSERS_PATH: "/opt/pw-browsers" }, { PATH: "/bin" })).toEqual({
      PATH: "/bin",
      PN_PLAYWRIGHT: "/usr/lib/node_modules/playwright/index.js",
      PLAYWRIGHT_BROWSERS_PATH: "/opt/pw-browsers",
    });
    expect(memberEnv({}, { PATH: "/bin" })).not.toHaveProperty("PN_PLAYWRIGHT");
  });
});
