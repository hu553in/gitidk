import { useLayoutEffect, useRef, useState } from 'react';

import type { Action, Selection, Status, Workspace } from '../model';
import { client } from './api';
import type { EditSession } from './FileEditor';
import { afterEdit, covers, fileEdit, fileOf, renamedSelection } from './state';

export const rowKey = ({ root, side, path }: Selection) => JSON.stringify([root, side, path]);

const openRow = '.file-open[aria-current]';

/** A file row, or the outermost closed folder that hides it. */
const visibleRow = (scope: ParentNode, row: string) =>
  scope.querySelector<HTMLElement>(
    `.file-folder:not([data-open]):has(${row}) > .folder-row > .folder-open, ${row}`
  );

/** The row of the given file, or else of the open one. Falls back to what is on screen. */
export function sidebarFocusTarget(root: string, file?: Selection | null) {
  const repo = document.querySelector(`.repository[data-root="${CSS.escape(root)}"]`);
  const tree = repo?.closest('.tree')?.getBoundingClientRect();
  const heading = repo?.querySelector<HTMLElement>('.repo-open');
  if (repo && tree && heading) {
    const title = heading.getBoundingClientRect();
    const key = file && CSS.escape(rowKey(file));
    const row = visibleRow(repo, key ? `[data-row="${key}"] .file-open` : openRow);
    const box = row?.getBoundingClientRect();
    if (box && box.top >= Math.max(tree.top, title.bottom) && box.bottom <= tree.bottom) return row;
    const middle = title.top + title.height / 2;
    if (middle >= tree.top && middle <= tree.bottom) return heading;
  }
  return document.querySelector<HTMLElement>('.hotkey');
}

/** The file in the diff pane and where the selection goes when Git changes that file. An edit holds it in place. */
export function useOpenFile(
  statusFor: (root: string) => Status | undefined,
  edits: ReadonlyMap<string, Action>
) {
  const [open, setOpen] = useState<{ selected: Selection; editing?: EditSession } | null>(null);
  const { selected = null, editing } = open ?? {};
  const select = (next: Selection | null) => setOpen(next && { selected: next });
  const status = selected ? statusFor(selected.root) : undefined;
  const file = selected && status ? fileOf(status, selected) : undefined;
  const pending = selected ? edits.get(selected.root) : undefined;
  const moving = !!selected && covers(fileEdit(pending), selected);
  const committing =
    selected?.side === 'changes' && (pending?.kind === 'commit' || pending?.kind === 'amend');
  if (selected && status && !file && !moving && !committing && !editing)
    select(renamedSelection(status, selected));
  const advancing = moving && (status?.[selected.side].length ?? 0) > 0;

  const revealing = useRef<Selection>(undefined);
  useLayoutEffect(() => {
    if (revealing.current !== selected) return;
    revealing.current = undefined;
    visibleRow(document, openRow)?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  return {
    selected: file || committing || advancing || editing ? selected : null,
    file,
    editing,
    startEdit: (session: EditSession) =>
      setOpen(current => current && { ...current, editing: session }),
    select,
    reveal: (next: Selection) => {
      revealing.current = next;
      select(next);
    },
    forget: (roots: ReadonlySet<string>) =>
      setOpen(current => (current && roots.has(current.selected.root) ? null : current)),
    /** Returns where work continues after an edit, and opens that file if the edit took the open one. */
    advance: (action: Action, before: Status, after: Status) => {
      const edit = fileEdit(action);
      if (!edit) return;
      const tree = client.getQueryData<Workspace>(['workspace'])?.view.file_tree ?? false;
      const nextAfter = (from: Selection) => afterEdit(from, edit.files, before, after, { tree });
      setOpen(current => {
        if (!current || current.editing || !covers(edit, current.selected)) return current;
        const next = nextAfter(current.selected);
        return next && { selected: next };
      });
      return nextAfter(selected && covers(edit, selected) ? selected : edit.first);
    },
  };
}
