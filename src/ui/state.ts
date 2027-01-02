import { treeFromPaths, type TreeItemData } from '@ui-sdk/core/tree';

import type { Action, Change, Fold, Selection, Status } from '../model';

export const itemPath = (path: string) => path.replace(/\/$/u, '');
export { singleLineLabel } from '../labels';
export const leaf = (path: string) => {
  const name = itemPath(path);
  return name.slice(name.lastIndexOf('/') + 1);
};
export const parent = (path: string) => {
  const name = itemPath(path);
  const slash = name.lastIndexOf('/');
  if (slash < 0) return '';
  return slash === 0 ? '/' : name.slice(0, slash);
};
export const dirty = (s: Status) => s.staged.length > 0 || s.changes.length > 0;
export const conflicted = (s: Status) => s.changes.some(f => f.conflict);
export const rev = (s: Status) => ({ head: s.head, branch: s.branch, upstream: s.upstream });
export const fileOf = (s: Status, sel: Selection) => s[sel.side].find(f => f.path === sel.path);

export function renamedSelection(status: Status, selected: Selection): Selection | null {
  const rename = status[selected.side].find(
    file => file.code === 'R' && file.oldPath === selected.path
  );
  return rename ? { ...selected, path: rename.path } : null;
}

/** The same file where it still has changes, on its own side first. */
export function survivingSide(status: Status | undefined, selected: Selection): Selection | null {
  if (!status) return null;
  if (fileOf(status, selected)) return selected;
  const other: Selection = { ...selected, side: selected.side === 'staged' ? 'changes' : 'staged' };
  return fileOf(status, other) ? other : null;
}

export type ProblemSource = Pick<Action, 'kind' | 'revision'> | { kind: 'review' | 'other' };
export type RepoProblem = ProblemSource & { root: string; text: string };

const isFileEdit = ({ kind }: ProblemSource) =>
  kind === 'files' ||
  kind === 'region' ||
  kind === 'discard' ||
  kind === 'discardTracked' ||
  kind === 'save';
/** A new result replaces an earlier problem of the same kind. All file edits count as one kind. */
export const replaces = (next: ProblemSource, problem: ProblemSource) =>
  next.kind === problem.kind || (isFileEdit(next) && isFileEdit(problem));

export function recovered(problem: ProblemSource, status: Status | undefined) {
  if (!status || !('revision' in problem)) return false;
  const { kind, revision } = problem;
  if (status.branch !== revision.branch) return false;
  const moved = status.head !== revision.head;
  if (kind === 'commit') return moved && status.staged.length === 0;
  if (kind === 'undo') return moved;
  if (kind === 'pull') return moved && status.behind === 0;
  if (kind === 'push')
    return (
      !!status.upstream &&
      status.upstream === revision.upstream &&
      status.ahead === 0 &&
      status.behind === 0
    );
  return kind !== 'save' && isFileEdit(problem) && !dirty(status);
}

export type TreeEntry =
  Change | { first: string; path: string; label: string; children: TreeEntry[]; files: Change[] };

export function changeTree(files: Change[], closed?: (path: string) => boolean) {
  const byPath = new Map(files.map(file => [itemPath(file.path), file]));
  const order: Change[] = [];
  function visit(item: TreeItemData): TreeEntry {
    if (!item.children) {
      const file = byPath.get(item.value)!;
      order.push(file);
      return file;
    }
    let { label, children, value } = item;
    while (children.length === 1 && children[0]?.children && !closed?.(value)) {
      label += '/' + children[0].label;
      value = children[0].value;
      children = children[0].children;
    }
    const start = order.length;
    const nodes = children.map(visit);
    return { first: item.value, path: value, label, children: nodes, files: order.slice(start) };
  }
  const nodes = treeFromPaths([...byPath.keys()].toSorted()).map(visit);
  return { nodes, order };
}
export type Layout = { open: boolean; staged: boolean; changes: boolean };
export const folded: Layout = { open: false, staged: true, changes: true };
export function layout(mode: Fold, s?: Status): Layout {
  if (!s || mode === 'none') return folded;
  const all = mode === 'all';
  return {
    open: all ? dirty(s) : s.changes.length > 0,
    changes: true,
    staged: all,
  };
}

type FileEdit = { first: Selection; files: Change[] };
/** The files an action takes out of one section. */
export function fileEdit(action: Action | undefined): FileEdit | undefined {
  if (!action) return;
  if ('target' in action) {
    const { root, side, file } = action.target;
    return { first: { root, side, path: file.path }, files: [file] };
  }
  if (action.kind !== 'files' && action.kind !== 'discardTracked') return;
  const { root, files } = action;
  const side = action.kind === 'files' ? action.side : 'changes';
  return { first: { root, side, path: files[0]!.path }, files };
}
export const covers = (edit: FileEdit | undefined, { root, side, path }: Selection) =>
  edit?.first.root === root && edit.first.side === side && edit.files.some(f => f.path === path);

export function afterEdit(
  sel: Selection,
  files: Change[],
  before: Status,
  after: Status,
  { tree }: { tree?: boolean } = {}
): Selection | null {
  if (!files.some(f => f.path === sel.path) || fileOf(after, sel)) return sel;
  if (after[sel.side].length === 0) return null;

  const order = (list: Change[]) => (tree ? changeTree(list).order : list);
  const previous = order(before[sel.side]);
  const index = previous.findIndex(f => f.path === sel.path);
  const remaining = new Set(after[sel.side].map(f => f.path));
  const next =
    previous.find((f, i) => i > index && remaining.has(f.path)) ??
    previous.findLast(f => remaining.has(f.path)) ??
    order(after[sel.side])[0]!;
  return { ...sel, path: next.path };
}
export function batchBlocked(files: Change[]) {
  return files.some(f => f.conflict || f.path.endsWith('/')) || files.every(f => f.dirtyOnly);
}

export function parentLabels(repos: readonly string[]) {
  const labels = new Map<string, string>();
  for (const roots of Map.groupBy(new Set(repos), leaf).values()) {
    if (roots.length < 2) continue;
    const parents = roots.map(parent);
    parents.forEach((path, i) => {
      const parts = path.split('/');
      let suffix = parts.pop()!;
      const ambiguous = () => parents.some((other, j) => i !== j && other.endsWith('/' + suffix));
      while (parts.length > 0 && ambiguous()) {
        suffix = parts.pop() + '/' + suffix;
      }
      labels.set(roots[i]!, suffix || '/');
    });
  }
  return labels;
}
