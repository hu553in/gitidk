import {
  type MutationState,
  useIsMutating,
  useMutation,
  useMutationState,
} from '@tanstack/react-query';
import { useState } from 'react';

import type { Action, Selection, Status, Target } from '../model';
import { api, client, message, refresh, statusQuery } from './api';
import { sidebarFocusTarget } from './openFile';
import { fileEdit, type ProblemSource, recovered, replaces, type RepoProblem, rev } from './state';

export interface Callbacks {
  undone: (root: string, message: string) => void;
  /** Returns the file where work continues. */
  updated: (
    action: Action,
    before: Status,
    after: Status | undefined
  ) => Selection | null | undefined;
  notify: (root: string, text: string | undefined, source?: ProblemSource) => void;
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

export function usePendingEdits() {
  const pending = useMutationState<MutationState<unknown, Error, Action>>({
    filters: { mutationKey: ['edit'], status: 'pending' },
  });
  const edits = new Map<string, Action>();
  for (const { variables: action } of pending) {
    if (action) edits.set('target' in action ? action.target.root : action.root, action);
  }
  return edits;
}

export function useProblems(
  statusFor: (root: string) => Status | undefined,
  edits: ReadonlyMap<string, Action>
) {
  const [problems, setProblems] = useState<RepoProblem[]>([]);
  const active = problems.filter(
    problem => edits.has(problem.root) || !recovered(problem, statusFor(problem.root))
  );
  // Forget a resolved problem, or it would come back with the next status change.
  if (active.length !== problems.length) setProblems(active);
  return {
    problems: Map.groupBy(active, problem => problem.root),
    /** Without text, only clears the problem it replaces. */
    report: (root: string, text: string | undefined, origin?: ProblemSource) => {
      const source = origin ?? { kind: 'other' as const };
      setProblems(current => {
        const rest = current.filter(p => p.root !== root || !replaces(source, p));
        if (text) return [...rest, { root, text, ...source }];
        return rest.length === current.length ? current : rest;
      });
    },
    dismiss: (issue: RepoProblem) => setProblems(current => current.filter(p => p !== issue)),
    forget: (roots: ReadonlySet<string>) =>
      setProblems(current => current.filter(p => !roots.has(p.root))),
  };
}

export function progressLabel(action: Action | undefined) {
  if (action?.kind === 'commit' && action.push) return 'Committing and pushing…';
  return action && progress[action.kind];
}

function keyboardFocus(root: string) {
  const active = document.activeElement;
  if (!active?.matches(':focus-visible')) return;
  const composer = active.closest('.composer')?.querySelector('textarea');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  for (const type of ['pointerdown', 'keydown', 'focusin'])
    document.addEventListener(type, cancel, { signal: controller.signal, capture: true });
  return (next: Selection | null | undefined, stayInCode: boolean) => {
    requestAnimationFrame(() => {
      if (controller.signal.aborted) return;
      cancel();
      if (document.activeElement !== document.body) return;
      const target = stayInCode
        ? document.querySelector<HTMLElement>('.detail .diff-scroll')
        : composer?.isConnected
          ? composer
          : undefined;
      (target ?? sidebarFocusTarget(root, next))?.focus({ preventScroll: true });
    });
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
  const active = () => client.isMutating({ mutationKey: key }) > 0;
  const revision = rev(status);
  const edit = useMutation({
    mutationKey: key,
    scope: { id: root },
    mutationFn: (action: Action) => api.edit(action),
    onMutate: () => ({
      status,
      updated,
      restoreFocus: errors === 'sidebar' ? keyboardFocus(root) : undefined,
    }),
    onSettled: async (result, error, action, before) => {
      if (result?.draft !== undefined) undone(root, result.draft);
      if (errors === 'sidebar')
        notify(root, error ? message(error) : undefined, {
          kind: action.kind,
          revision: action.revision,
        });
      if (result?.warning)
        notify(
          root,
          result.warning,
          result.pushFailed ? { kind: 'push', revision: action.revision } : { kind: 'review' }
        );
      else if (!error && action.kind === 'commit' && action.push)
        notify(root, undefined, { kind: 'push', revision: action.revision });
      await refresh(root);
      const state = client.getQueryState<Status>(statusQuery(root).queryKey);
      const current = state?.status === 'success' ? state.data : undefined;
      const saved = action.kind === 'save' && !error && !result?.stale;
      const next =
        before && !error && !result?.stale && (current || saved)
          ? before.updated(action, before.status, current)
          : fileEdit(action)?.first;
      before?.restoreFocus?.(
        next,
        action.kind === 'region' &&
          !!current?.[action.target.side].some(f => f.path === action.target.file.path)
      );
    },
  });
  const run: typeof edit.mutate = (action, options) => {
    if (!active()) edit.mutate(action, options);
  };
  function commit(text: string, push: boolean, clear: () => void) {
    if (active()) return;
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
    push: () => run({ kind: 'push', root, revision }),
    run,
    save: (target: Target, original: string, text: string) =>
      active()
        ? Promise.resolve(undefined)
        : edit.mutateAsync({ kind: 'save', revision, target, original, text }),
    move: ({ side, file }: Target) => run({ kind: 'files', root, revision, side, files: [file] }),
    discard: (target: Target) => run({ kind: 'discard', revision, target }),
  };
}
