import {
  type MutationState,
  useIsMutating,
  useMutation,
  useMutationState,
} from '@tanstack/react-query';

import type { Action, Status, Target } from '../model';
import { api, client, message, refresh, statusQuery } from './api';
import { rev } from './state';

export interface Callbacks {
  undone: (root: string, message: string) => void;
  updated: (action: Action, before: Status, after: Status) => void;
  notify: (root: string, text?: string) => void;
}

const progress: Partial<Record<Action['kind'], string>> = {
  fetch: 'Fetching…',
  pull: 'Pulling…',
  push: 'Pushing…',
  commit: 'Committing…',
  switch: 'Switching branches…',
  branch: 'Creating branch…',
  undo: 'Undoing last commit…',
  amend: 'Editing commit message…',
  forcePush: 'Pushing with lease…',
  discardTracked: 'Discarding changes…',
};

export function usePendingEdit(root: string | undefined) {
  const [pending] = useMutationState<MutationState<unknown, Error, Action>>({
    filters: { mutationKey: ['edit', root], status: 'pending' },
  });
  return pending?.variables;
}

export function useProgress(root: string) {
  const action = usePendingEdit(root);
  if (action?.kind === 'commit' && action.push) return 'Committing and pushing…';
  return action && progress[action.kind];
}

export function sidebarFocusTarget(root: string) {
  const repo = document.querySelector(`.repository[data-root="${CSS.escape(root)}"]`);
  const selected = repo?.querySelector<HTMLButtonElement>('.file-open[aria-current]');
  if (selected?.checkVisibility()) return selected;
  return (
    repo?.querySelector<HTMLButtonElement>('.repo-open') ??
    document.querySelector<HTMLButtonElement>('.hotkey')
  );
}

const visible = (file: HTMLElement) => file.checkVisibility();

function keyboardFocus(root: string) {
  const button = document.activeElement;
  if (!(button instanceof HTMLButtonElement) || !button.matches(':focus-visible')) return;
  const row = button.closest('.file, .file-folder');
  const section = row?.closest('.section');
  const files = () => Array.from(section?.querySelectorAll<HTMLButtonElement>('.file-open') ?? []);
  const start = files().findIndex(file => row?.contains(file));
  return () => {
    if (document.activeElement !== document.body) return;
    const remaining = files();
    const nearby = remaining.slice(start).find(visible) ?? remaining.findLast(visible);
    (nearby ?? sidebarFocusTarget(root))?.focus();
  };
}

export function useOperations(
  root: string,
  status: Status,
  { updated, notify, undone }: Callbacks,
  errors: 'sidebar' | 'dialog' = 'sidebar'
) {
  const key = ['edit', root];
  const busy = useIsMutating({ mutationKey: key }) > 0;
  const revision = rev(status);
  const edit = useMutation({
    mutationKey: key,
    scope: { id: root },
    mutationFn: (action: Action) => api.edit(action),
    onMutate: () => {
      const restoreFocus = keyboardFocus(root);
      notify(root);
      return { status, updated, restoreFocus };
    },
    onError: e => {
      if (errors === 'sidebar') notify(root, message(e));
    },
    onSettled: async (result, error, action, before) => {
      if (result?.draft !== undefined) undone(root, result.draft);
      if (result?.warning) notify(root, result.warning);
      await refresh(root);
      const state = client.getQueryState<Status>(statusQuery(root).queryKey);
      const current = state?.status === 'success' ? state.data : undefined;
      if (before && current && !error) before.updated(action, before.status, current);
      if (
        action.kind === 'region' &&
        current?.[action.target.side].some(f => f.path === action.target.file.path)
      )
        return;
      if (before?.restoreFocus) requestAnimationFrame(before.restoreFocus);
    },
  });
  function commit(text: string, push: boolean, clear: () => void) {
    void edit
      .mutateAsync({ kind: 'commit', root, revision, message: text, files: status.staged, push })
      .then(clear, () => {});
  }
  return {
    busy,
    pending: edit.isPending,
    error: edit.error,
    dismissError: edit.reset,
    commit,
    push: () => edit.mutate({ kind: 'push', root, revision }),
    run: edit.mutate,
    move: ({ side, file }: Target) =>
      edit.mutate({ kind: 'files', root, revision, side, files: [file] }),
    discard: (target: Target) => edit.mutate({ kind: 'discard', revision, target }),
  };
}
