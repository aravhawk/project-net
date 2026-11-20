import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PortfolioDraft } from "@/lib/agents/portfolio";
import type { ArtifactView } from "@/lib/agents/run-view";
import { PortfolioResults } from "./portfolio-results";

const draft: PortfolioDraft = {
  format: "science_fair",
  lines: [
    { text: "Built a study timer.", sources: ["S1"] },
    { text: "Added a start button.", sources: ["S2"] },
  ],
  sources: [
    { id: "S1", kind: "project", label: "Study timer", url: "/e/abc" },
    { id: "S2", kind: "commit", label: "Commit abc1234 in ada/study-timer", url: "https://github.com/ada/study-timer/commit/abc1234" },
  ],
};
const artifacts = [{ type: "portfolio", name: "portfolio.json", label: "Science fair abstract", text: JSON.stringify(draft) }] as unknown as ArtifactView[];

describe("PortfolioResults", () => {
  it("links every source of a science fair abstract to its entry or commit", () => {
    const html = renderToStaticMarkup(createElement(PortfolioResults, { artifacts, target: null }));
    expect(html).toMatch(/<a [^>]*href="\/e\/abc"[^>]*>Study timer<\/a>/);
    expect(html).toMatch(/<a [^>]*href="https:\/\/github\.com\/ada\/study-timer\/commit\/abc1234"[^>]*>Commit abc1234 in ada\/study-timer<\/a>/);
  });
});
