import type { GithubClient, GithubRepo } from "./app";

/**
 * Development only: a stand-in for the GitHub App so the whole Launch Kit interface works with `pnpm dev` and no keys.
 * It "installs" on an account called dev-account, lists a few repositories (one private, one fork, one archived, to show
 * why those cannot be used) and pretends to open a pull request.
 */
export const FAKE_ACCOUNT = "dev-account";

const repo = (id: number, name: string, over: Partial<GithubRepo> = {}): GithubRepo => ({
  id,
  fullName: `${FAKE_ACCOUNT}/${name}`,
  owner: FAKE_ACCOUNT,
  name,
  description: null,
  isPrivate: false,
  fork: false,
  archived: false,
  defaultBranch: "main",
  pushedAt: "2026-11-10T12:00:00Z",
  htmlUrl: `https://github.com/${FAKE_ACCOUNT}/${name}`,
  ...over,
});

export const FAKE_REPOS: GithubRepo[] = [
  repo(1, "study-timer", { description: "A 25 minute timer that roasts you when you leave the tab.", pushedAt: "2026-11-17T18:00:00Z" }),
  repo(2, "robot-arm-controller", { description: "Serial controller for a four joint robot arm.", pushedAt: "2026-11-12T09:30:00Z" }),
  repo(3, "journal-notes", { isPrivate: true, description: "Private notes.", pushedAt: "2026-11-15T20:00:00Z" }),
  repo(4, "forked-library", { fork: true, description: "A fork.", pushedAt: "2026-10-02T10:00:00Z" }),
  repo(5, "old-experiment", { archived: true, description: "Archived.", pushedAt: "2025-03-01T10:00:00Z" }),
];

export const FAKE_README = `# study-timer

A timer.

## Run

npm start
`;

export function fakeGithubClient(): GithubClient {
  return {
    installUrl: (state) => `/api/github/app/callback?fake=1&state=${encodeURIComponent(state)}`,
    completeInstall: async () => ({ accountLogin: FAKE_ACCOUNT }),
    listRepos: async () => FAKE_REPOS,
    getRepo: async (_installationId, name) => FAKE_REPOS.find((r) => r.fullName === name) ?? null,
    getReadme: async () => ({ path: "README.md", text: FAKE_README }),
    listCommits: async (_installationId, repoName, limit) =>
      [
        ["Add the timer and the start button", "2026-11-03T16:20:00Z"],
        ["Show the streak in the tab title", "2026-11-08T21:05:00Z"],
        ["Roast the user after two minutes away", "2026-11-14T18:40:00Z"],
      ]
        .slice(0, limit)
        .map(([message, date], i) => ({ sha: `a1b2c3${i}d4e5f60718293a4b5c6d7e8f90123456`.slice(0, 40), message, date, url: `https://github.com/${repoName}/commit/a1b2c3${i}` })),
    readToken: async (_installationId, name) => {
      const repo = FAKE_REPOS.find((r) => r.fullName === name);
      return repo && !repo.isPrivate ? { token: "fake-installation-token", expiresAt: new Date(Date.now() + 3_600_000).toISOString(), repo } : null;
    },
    openPullRequest: async (input) => ({ url: `https://github.com/${input.repo}/pull/1`, number: 1 }),
    uninstall: async () => undefined,
  };
}
