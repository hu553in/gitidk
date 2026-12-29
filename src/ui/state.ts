import { treeFromPaths, type TreeItemData } from "@ui-sdk/core/tree";
import type { Selection, Status, Change, Fold } from "../model";

export const itemPath = (path: string) => path.replace(/\/$/, "");
export const singleLineLabel = (text: string) =>
  text
    .replace(/\r\n|[\n\v\f\r\u0085\u2028\u2029]/g, "↵")
    .replaceAll("\t", "⇥")
    .replace(
      /\p{Bidi_Control}/gu,
      (ch) => `⟨U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`,
    );
export const leaf = (path: string) => {
  const name = itemPath(path);
  return name.slice(name.lastIndexOf("/") + 1);
};
export const parent = (path: string) => {
  const name = itemPath(path);
  return name.slice(0, Math.max(0, name.lastIndexOf("/")));
};
export const dirty = (s: Status) => !!(s.staged.length || s.changes.length);
export const conflicted = (s: Status) => s.changes.some((f) => f.conflict);
export const rev = (s: Status) => ({ head: s.head, branch: s.branch, upstream: s.upstream });
export const fileOf = (s: Status, sel: Selection) => s[sel.side].find((f) => f.path === sel.path);
export type TreeEntry = Change | { path: string; label: string; children: TreeEntry[]; files: Change[] };

export function changeTree(files: Change[]) {
  const byPath = new Map(files.map((file) => [itemPath(file.path), file]));
  const order: Change[] = [];
  function visit(item: TreeItemData): TreeEntry {
    if (!item.children) {
      const file = byPath.get(item.value)!;
      order.push(file);
      return file;
    }
    let { label, children, value } = item;
    while (children.length === 1 && children[0].children) {
      label += "/" + children[0].label;
      value = children[0].value;
      children = children[0].children;
    }
    const start = order.length;
    const nodes = children.map(visit);
    return { path: value, label, children: nodes, files: order.slice(start) };
  }
  const nodes = treeFromPaths([...byPath.keys()].sort()).map(visit);
  return { nodes, order };
}
export type Layout = { open: boolean; staged: boolean; changes: boolean };
export const folded: Layout = { open: false, staged: true, changes: true };
export function layout(mode: Fold, s?: Status): Layout {
  if (!s || mode === "none") return folded;
  const all = mode === "all";
  return {
    open: all ? dirty(s) : s.changes.length > 0,
    changes: true,
    staged: all,
  };
}

export function afterEdit(
  sel: Selection,
  files: Change[],
  before: Status,
  after: Status,
  { tree }: { tree?: boolean } = {},
): Selection | null {
  if (!files.some((f) => f.path === sel.path) || fileOf(after, sel)) return sel;
  if (!after[sel.side].length) return null;

  const order = tree ? changeTree(before[sel.side]).order : before[sel.side];
  const index = order.findIndex((f) => f.path === sel.path);
  const remaining = new Set(after[sel.side].map((f) => f.path));
  const next =
    order.find((f, i) => i > index && remaining.has(f.path)) ?? order.findLast((f) => remaining.has(f.path));
  return next ? { ...sel, path: next.path } : null;
}
export function canDiscard(f: Change) {
  return !f.conflict && !f.submodule && ["M", "D", "?"].includes(f.code);
}

export function parentLabels(repos: readonly string[]) {
  const labels = new Map<string, string>();
  for (const roots of Map.groupBy(new Set(repos), leaf).values()) {
    if (roots.length < 2) continue;
    const parents = roots.map(parent);
    parents.forEach((path, i) => {
      const parts = path.split("/");
      let suffix = parts.pop()!;
      while (parts.length && parents.some((other, j) => i !== j && other.endsWith("/" + suffix))) {
        suffix = parts.pop() + "/" + suffix;
      }
      labels.set(roots[i], suffix || "/");
    });
  }
  return labels;
}
