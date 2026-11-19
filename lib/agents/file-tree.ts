/** Turns the flat list of changed files into the nested tree the file panel draws. Pure. */

export type FileTreeFile = { path: string; status: "new" | "changed"; additions: number; deletions: number };

export type FileTreeNode =
  | { type: "dir"; name: string; path: string; children: FileTreeNode[] }
  | { type: "file"; name: string; path: string; file: FileTreeFile };

/** Folders before files, then alphabetical. A folder holding a single folder is not collapsed: the panel stays predictable. */
export function buildFileTree(files: readonly FileTreeFile[]): FileTreeNode[] {
  const root: FileTreeNode[] = [];
  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    let level = root;
    parts.forEach((name, i) => {
      const path = parts.slice(0, i + 1).join("/");
      if (i === parts.length - 1) {
        level.push({ type: "file", name, path, file });
        return;
      }
      let dir = level.find((n): n is Extract<FileTreeNode, { type: "dir" }> => n.type === "dir" && n.name === name);
      if (!dir) {
        dir = { type: "dir", name, path, children: [] };
        level.push(dir);
      }
      level = dir.children;
    });
  }
  sortNodes(root);
  return root;
}

function sortNodes(nodes: FileTreeNode[]) {
  nodes.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, "en") : a.type === "dir" ? -1 : 1));
  for (const n of nodes) if (n.type === "dir") sortNodes(n.children);
}

/** How many files in a node (a file counts itself), for the folder summary. */
export function countFiles(node: FileTreeNode): number {
  return node.type === "file" ? 1 : node.children.reduce((sum, c) => sum + countFiles(c), 0);
}

/** Whether any file under a node is new or changed in this run: a folder shows the dot too when it is collapsed. */
export function folderStatus(node: FileTreeNode): "new" | "changed" | null {
  if (node.type === "file") return node.file.status;
  let found: "new" | "changed" | null = null;
  for (const c of node.children) {
    const s = folderStatus(c);
    if (s === "new") return "new";
    if (s) found = s;
  }
  return found;
}
