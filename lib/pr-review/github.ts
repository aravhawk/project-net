import type { ChangedFile } from "./findings";

export type PullRequest = {
  number: number;
  title: string;
  body: string | null;
  draft: boolean;
  base: { ref: string };
  head: { sha: string };
};

export type ReviewComment = { path: string; line: number | null; body: string };

export type NewReview = {
  commit_id: string;
  body: string;
  event: "COMMENT";
  comments: { path: string; line: number; start_line?: number; side: "RIGHT"; start_side?: "RIGHT"; body: string }[];
};

export type GitHub = ReturnType<typeof githubClient>;

export function githubClient(token: string, repository: string, apiUrl = "https://api.github.com") {
  const headers = {
    authorization: `Bearer ${token}`,
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
  };

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${apiUrl}/repos/${repository}${path}`, {
      method,
      headers: body ? { ...headers, "content-type": "application/json" } : headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw new Error(`GitHub ${method} ${path} failed: ${response.status} ${(await response.text()).slice(0, 300)}`);
    return (await response.json()) as T;
  }

  async function paginate<T>(path: string): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; ; page++) {
      const batch = await request<T[]>("GET", `${path}?per_page=100&page=${page}`);
      all.push(...batch);
      if (batch.length < 100) return all;
    }
  }

  return {
    pull: (number: number) => request<PullRequest>("GET", `/pulls/${number}`),
    files: (number: number) => paginate<ChangedFile>(`/pulls/${number}/files`),
    reviewComments: (number: number) => paginate<ReviewComment>(`/pulls/${number}/comments`),
    reviews: (number: number) => paginate<{ body: string | null }>(`/pulls/${number}/reviews`),
    createReview: (number: number, review: NewReview) => request<{ html_url: string }>("POST", `/pulls/${number}/reviews`, review),
    setStatus: (sha: string, state: "pending" | "success" | "failure", description: string) =>
      request("POST", `/statuses/${sha}`, { state, context: "pr-review", description: description.slice(0, 140) }),
    async tarball(sha: string): Promise<Buffer> {
      const response = await fetch(`${apiUrl}/repos/${repository}/tarball/${sha}`, { headers });
      if (!response.ok) throw new Error(`GitHub tarball failed: ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    },
  };
}
