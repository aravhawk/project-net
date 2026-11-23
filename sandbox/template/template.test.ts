import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Template } from "e2b";
import { describe, expect, it } from "vitest";
import { TENANT_PATH } from "../../lib/agents/sandbox/tenancy";
import { BUNDLE_PATH } from "../runner/build.mjs";
import { NODE_BIN, NODE_CHECK_SCRIPT, NODE_MAJOR, PNPM_VERSION, PN_RUNNER_BUNDLE, PN_RUNNER_DIST_FILE, REMOVE_BASE_NODE_COMMANDS, template } from "./template";

const dockerfile = Template.toDockerfile(template);

describe("sandbox template", () => {
  it("looks for the runner bundle where the runner build writes it", () => {
    expect(PN_RUNNER_DIST_FILE).toBe(BUNDLE_PATH);
  });

  it("pins the global pnpm to the version in package.json", () => {
    const { packageManager } = JSON.parse(readFileSync(path.resolve(__dirname, "../../package.json"), "utf8"));
    expect(packageManager).toBe(`pnpm@${PNPM_VERSION}`);
    expect(dockerfile).toContain(`install -g pnpm@${PNPM_VERSION}`);
  });

  it("removes the base image's Node right after installing nodesource's, before any global install", () => {
    const install = dockerfile.indexOf("apt-get install -y --no-install-recommends nodejs");
    expect(install).toBeGreaterThan(-1);
    let last = install;
    for (const command of REMOVE_BASE_NODE_COMMANDS) {
      const at = dockerfile.indexOf(command);
      expect(at).toBeGreaterThan(last);
      last = at;
    }
    expect(dockerfile.indexOf("npm install -g")).toBeGreaterThan(last);
    expect(REMOVE_BASE_NODE_COMMANDS.join(" ")).toMatch(/\/usr\/local\/bin\/node .*\/usr\/local\/bin\/npm .*\/usr\/local\/bin\/npx .*\/usr\/local\/bin\/corepack/);
    expect(REMOVE_BASE_NODE_COMMANDS.join(" ")).toContain("/usr/local/lib/node_modules");
  });

  it("starts the runner with the absolute Node path", () => {
    expect(NODE_BIN).toBe("/usr/bin/node");
    expect(dockerfile).toContain(`exec ${NODE_BIN} ${PN_RUNNER_BUNDLE}`);
    expect(dockerfile).not.toContain("exec node ");
  });

  it("checks Node as root before the runner is added and as the template user at the end", () => {
    const first = dockerfile.indexOf("set -eu");
    const last = dockerfile.lastIndexOf("set -eu");
    expect(first).toBeLessThan(dockerfile.indexOf(PN_RUNNER_BUNDLE));
    expect(last).toBeGreaterThan(dockerfile.indexOf("USER user"));
    expect(last).toBeGreaterThan(first);
  });

  describe("node check script", () => {
    it("covers the tenant PATH and the build step's own PATH, and requires the Node major", () => {
      expect(NODE_CHECK_SCRIPT).toContain(TENANT_PATH);
      expect(NODE_CHECK_SCRIPT).toContain('"$PATH"');
      expect(NODE_CHECK_SCRIPT).toContain(`v${NODE_MAJOR}.`);
      expect(NODE_CHECK_SCRIPT).toContain(PNPM_VERSION);
    });

    it("is valid shell", () => {
      expect(() => execFileSync("sh", ["-n", "-c", NODE_CHECK_SCRIPT])).not.toThrow();
    });

    it("fails when node under the PATH is the wrong version", () => {
      const bin = mkdtempSync(path.join(tmpdir(), "pn-node-"));
      writeFileSync(path.join(bin, "node"), "#!/bin/sh\necho v20.9.0\n", { mode: 0o755 });
      try {
        expect(() => execFileSync("sh", ["-c", NODE_CHECK_SCRIPT], { env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` }, stdio: "pipe" })).toThrow(/Expected Node 24/);
      } finally {
        rmSync(bin, { recursive: true });
      }
    });
  });
});
