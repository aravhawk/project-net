import { describe, expect, it } from "vitest";
import { buildFileTree, countFiles, folderStatus, type FileTreeFile } from "./file-tree";

const f = (path: string, status: "new" | "changed" = "new"): FileTreeFile => ({ path, status, additions: 1, deletions: 0 });

describe("buildFileTree", () => {
  const tree = buildFileTree([f("src/roasts.ts"), f("package.json", "changed"), f("src/App.tsx"), f("src/ui/button.tsx")]);

  it("lists folders before files, alphabetically", () => {
    expect(tree.map((n) => n.name)).toEqual(["src", "package.json"]);
    const src = tree[0];
    expect(src.type === "dir" && src.children.map((n) => n.name)).toEqual(["ui", "App.tsx", "roasts.ts"]);
  });
  it("counts the files under a folder", () => {
    expect(countFiles(tree[0])).toBe(3);
    expect(countFiles(tree[1])).toBe(1);
  });
  it("reports new over changed for a folder", () => {
    expect(folderStatus(tree[0])).toBe("new");
    expect(folderStatus(buildFileTree([f("a/b.ts", "changed")])[0])).toBe("changed");
  });
});
