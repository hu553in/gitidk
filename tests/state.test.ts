import { test, expect } from "bun:test";
import { afterEdit, changeTree, layout, parentLabels } from "../src/ui/state";
import type { Selection, Status } from "../src/model";

function snapshot(changes: string, staged: string): Status {
  const list = (text: string) => [...text].map((path) => ({ path, code: "M" }));
  return { branch: "main", head: "abc", ahead: 0, behind: 0, changes: list(changes), staged: list(staged) };
}
test.each(["changes", "staged"])("Moving files in %s selects next, then previous, then closes", (side) => {
  const other = side === "changes" ? "staged" : "changes";
  let s = side === "changes" ? snapshot("ABCDE", "") : snapshot("", "ABCDE");
  let sel: Selection | null = { root: "/project", side, path: "C" };
  for (const path of ["D", "E", "B", "A", null]) {
    const file = s[side].find((f) => f.path === sel?.path)!;
    const next = { ...s, [side]: s[side].filter((f) => f !== file), [other]: [...s[other], file] };
    sel = afterEdit(sel!, [file], s, next);
    expect(sel).toEqual(path ? { root: "/project", side, path } : null);
    s = next;
  }
});
test("Partial edits and sibling actions keep the selection, moving a whole section closes it", () => {
  const selection: Selection = { root: "/repo", side: "changes", path: "A" };
  const staged: Selection = { ...selection, side: "staged" };
  const s = snapshot("AB", "");
  const mm = snapshot("AB", "A");
  const ready = snapshot("", "AB");
  expect(afterEdit(selection, [s.changes[0]], s, mm)).toEqual(selection);
  expect(afterEdit(staged, [ready.staged[0]], ready, snapshot("A", "AB"))).toEqual(staged);
  expect(afterEdit(selection, [s.changes[1]], s, snapshot("A", "B"))).toEqual(selection);
  expect(afterEdit(selection, s.changes, s, ready)).toBeNull();
  expect(afterEdit(staged, ready.staged, ready, s)).toBeNull();
});
test("Stage in tree view follows the next displayed file, including untracked files", () => {
  const [root, first, next] = ["README.md", "src/lib/a.ts", "src/lib/b.ts"].map((path) => ({
    path,
    code: "?",
  }));
  const before = { ...snapshot("", ""), changes: [first, root, next] };
  const after = { ...before, changes: [root, next], staged: [first] };
  const selection: Selection = { root: "/repo", side: "changes", path: first.path };
  expect(changeTree(before.changes).order).toEqual([first, next, root]);
  expect(afterEdit(selection, [first], before, after)).toEqual({ ...selection, path: root.path });
  expect(afterEdit(selection, [first], before, after, { tree: true })).toEqual({
    ...selection,
    path: next.path,
  });
});
test("Moving a folder from its second file selects the first sibling after the folder", () => {
  const [a, b, next, last] = ["src/a", "src/b", "LICENSE", "README"].map((path) => ({ path, code: "M" }));
  const before = { ...snapshot("", ""), changes: [last, a, b, next] };
  const after = { ...before, changes: [last, next], staged: [a, b] };
  const selection: Selection = { root: "/repo", side: "changes", path: b.path };
  expect(afterEdit(selection, [a, b], before, after, { tree: true })).toEqual({
    ...selection,
    path: next.path,
  });
});
test("A compact folder selects its entire subtree and excludes similarly named siblings", () => {
  const view = { path: "src/ui/views/App.tsx", code: "M" };
  const child = { path: "src/ui/views/pages/Home.tsx", code: "?" };
  const other = { path: "src-old/ui/views/App.tsx", code: "D" };
  const tree = changeTree([view, other, child]);
  const folder = tree.nodes.find((entry) => entry.path === "src/ui/views");
  expect(folder).toMatchObject({ files: [child, view] });
});
test("Folding affects only matching repos and sections", () => {
  expect(layout("all", snapshot("", "")).open).toBeFalse();
  expect(layout("all", snapshot("", "B")).open).toBeTrue();
  expect(layout("all", snapshot("A", "B"))).toEqual({ open: true, staged: true, changes: true });
  expect(layout("unstaged", snapshot("", "B")).open).toBeFalse();
  expect(layout("unstaged", snapshot("A", "B"))).toEqual({ open: true, staged: false, changes: true });
  expect(layout("none", snapshot("A", "B")).open).toBeFalse();
});

test("Only duplicate repository names need a distinguishing parent path", () => {
  const repos = ["/one/web/app", "/two/web/app", "/mobile/app", "/mobile/unique"];
  expect(Object.fromEntries(parentLabels(repos))).toEqual({
    "/one/web/app": "one/web",
    "/two/web/app": "two/web",
    "/mobile/app": "mobile",
  });
});

test("Parent paths stay distinct when one is the suffix of another", () => {
  const repos = ["/app", "/work/app", "/me/work/app/", "/Users/me/work/app", "/work/app/app"];
  expect(Object.fromEntries(parentLabels(repos))).toEqual({
    "/app": "/",
    "/work/app": "/work",
    "/me/work/app/": "/me/work",
    "/Users/me/work/app": "Users/me/work",
    "/work/app/app": "app",
  });
});
