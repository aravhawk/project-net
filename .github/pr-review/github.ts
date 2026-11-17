import type { ChangedFile } from "./diff.ts";

export type PullRequest = {
  number: number;
  title: string;
  body: string | null;
  draft: boolean;
  base: { ref: string };
  head: { sha: string; ref: string };
};

export type ReviewComment = { path: string; line: number | null; body: string };

export type NewReview = {
  commit_id: string;
  body: string;
  event: "COMMENT";
  comments: { path: string; line: number; start_line?: number; side: "RIGHT"; start_side?: "RIGHT"; body: string }[];
};

export function githubClient(token: string, repository: string, apiUrl = "https://api.github.com") {
  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${apiUrl}/repos/${repository}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw new Error(`GitHub ${method} ${path} failed: ${response.status} ${await response.text()}`);
    return (await response.json()) as T;
  }

  async function paginate<T>(path: string): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; ; page++) {
      const batch = await request<T[]>("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      all.push(...batch);
      if (batch.length < 100) return all;
    }
  }

  return {
    pull: (number: number) => request<PullRequest>("GET", `/pulls/${number}`),
    files: (number: number) => paginate<ChangedFile>(`/pulls/${number}/files`),
    reviewComments: (number: number) => paginate<ReviewComment>(`/pulls/${number}/comments`),
    reviews: (number: number) => paginate<{ body: string | null }>(`/pulls/${number}/reviews`),
    createReview: (number: number, review: NewReview) => request<{ id: number; html_url: string }>("POST", `/pulls/${number}/reviews`, review),
  };
}
