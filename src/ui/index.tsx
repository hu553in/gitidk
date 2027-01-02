import { Add01Icon, Folder01Icon } from '@hugeicons/core-free-icons';
import {
  type MutationState,
  partialMatchKey,
  QueryClientProvider,
  useMutation,
  useMutationState,
  useQueries,
  useQuery,
} from '@tanstack/react-query';
import { Menu } from '@ui-sdk/react/menu';
import { Resizable, ResizableHandle, ResizablePanel } from '@ui-sdk/react/resizable';
import { useShortcut } from '@ui-sdk/react/shortcuts';
import { Toolbar, ToolbarButton } from '@ui-sdk/react/toolbar';
import {
  Activity,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

import { labels } from '../labels';
import type { Action, Selection, Status, Update, Workspace } from '../model';
import {
  clampSidebar,
  defaultFontSize,
  diffFontSize,
  diffMin,
  dividerWidth,
  sidebarMax,
  sidebarMin,
  splitDiffMin,
} from '../sizing';
import { ActionsMenu, menuController, More } from './ActionsMenu';
import { api, client, message, refresh, send, signals, statusQuery } from './api';
import { BranchDialog } from './BranchDialog';
import { Icon, Loading, Problem, Tool, useDelayed } from './controls';
import { DiffPane } from './Diff';
import { zoomBlocked } from './diffView';
import { type EditSession, FileEditor } from './FileEditor';
import { HistoryDialog, type RepositoryDialog } from './HistoryDialog';
import { useLayout } from './layout';
import { sidebarFocusTarget, useOpenFile } from './openFile';
import { type Callbacks, progressLabel, usePendingEdits, useProblems } from './operations';
import { folds, Palette, type PaletteCommand, type ViewerMode } from './Palette';
import { Chevron, Repository } from './Sidebar';
import { dirty, leaf, parent, parentLabels, singleLineLabel, survivingSide } from './state';
import type { Viewer } from './zoom';
import './style.css';

function App() {
  const q = useQuery({ queryKey: ['workspace'], queryFn: () => api.workspace() });
  const error = q.error?.message ?? q.data?.error;
  if (error)
    return (
      <div className='empty'>
        <div className='electrobun-webkit-app-region-drag absolute inset-x-0 top-0 h-12' />
        <h2>Could not load settings</h2>
        <div className='max-w-[80vw]'>
          <Problem text={error} />
        </div>
        <p>Check the settings file, then reopen GitIDK.</p>
      </div>
    );
  return q.data ? (
    <WindowUI workspace={q.data} />
  ) : (
    <Loading className='empty'>Loading workspace…</Loading>
  );
}

function watchSize(resize: () => void) {
  window.addEventListener('resize', resize);
  return () => window.removeEventListener('resize', resize);
}

function Split({
  savedWidth,
  save,
  children: [sidebar, renderDetail],
}: {
  savedWidth: number | undefined;
  save: (width: number) => void;
  children: [ReactNode, (wide: boolean) => ReactNode];
}) {
  const space = useSyncExternalStore(watchSize, () => window.innerWidth - dividerWidth);
  const [initialWidth] = useState(() =>
    Math.round(savedWidth ?? Math.min(460, Math.max(345, window.innerWidth * 0.34)))
  );
  const [preferred, setPreferred] = useState(initialWidth);
  const [draft, setDraft] = useState<number>();
  const start = clampSidebar(preferred, space);
  const sidebarWidth = clampSidebar(draft ?? preferred, space);
  const pixels = (percent: number) => clampSidebar(Math.round((space * percent) / 100), space);
  const pct = (sidebarWidth / space) * 100;
  const wide = space - sidebarWidth >= splitDiffMin;
  const detail = useMemo(() => renderDetail(wide), [renderDetail, wide]);
  const clicked = useRef<HTMLButtonElement | null>(null);

  function commit(width: number) {
    if (width === preferred) return;
    setPreferred(width);
    save(width);
  }

  return (
    <Resizable
      className='frame'
      layout={[pct, 100 - pct]}
      onLayoutChange={([percent], details) => {
        if (details.reason === 'resize' || percent === undefined) {
          details.cancel();
          return;
        }
        const width = pixels(percent);
        if (width === sidebarWidth) {
          details.cancel();
          return;
        }
        // The SDK must see this move before it can undo it on Escape in the same frame.
        flushSync(() => setDraft(width === start ? undefined : width));
      }}
      onLayoutCommit={([percent], details) => {
        setDraft(undefined);
        if (percent === undefined || details.event?.type === 'pointercancel') return;
        const width = pixels(percent);
        if (width !== start) commit(width);
      }}
      onClickCapture={event => {
        const button = event.target instanceof Element ? event.target.closest('button') : null;
        if (event.detail <= 1) {
          clicked.current = button;
          return;
        }
        if (button && button.dataset['repeat'] === undefined && button !== clicked.current) {
          clicked.current = null;
          event.stopPropagation();
        }
      }}
    >
      {sidebar}
      <ResizableHandle
        className='divider'
        style={{ width: dividerWidth }}
        aria-label='Resize sidebar'
        onDoubleClick={event => {
          event.preventDefault();
          commit(initialWidth);
        }}
      />
      {detail}
    </Resizable>
  );
}

function WindowUI({ workspace }: { workspace: Workspace }) {
  const { repos, view } = workspace;
  const results = useQueries({ queries: repos.map(statusQuery) });
  const entries = results.map(({ data, error, isPending }, i) => ({
    root: repos[i]!,
    status: error ? undefined : data,
    error,
    isPending,
  }));
  const statusFor = (root: string) => entries[repos.indexOf(root)]?.status;
  const edits = usePendingEdits();
  const openFile = useOpenFile(statusFor, edits);
  const { selected, file, editing, select, reveal, advance } = openFile;
  const { problems, report, dismiss, forget } = useProblems(statusFor, edits);
  const sidebar = useLayout();
  const [palette, setPalette] = useState(false);
  const [dialog, setDialog] = useState<
    RepositoryDialog | { mode: 'branches'; root: string; status: Status }
  >();
  const viewer = useRef<Viewer>(undefined);
  const [viewerMode, setViewerMode] = useState<ViewerMode>();
  const setViewer = useCallback((next?: Viewer) => {
    viewer.current = next;
    // Keep callbacks that capture the patch out of the palette's previous render.
    setViewerMode(next && { zoom: !!next.zoom, preview: next.preview });
  }, []);
  const [notice, setNotice] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [added, setAdded] = useState(new Set<string>());
  const settings = useMutation({
    mutationKey: ['settings'],
    scope: { id: 'settings' },
    mutationFn: (change: Update) => api.update(change),
    onSuccess: (next, change) => {
      if ('remove' in change) {
        const removed = new Set(change.remove);
        for (const root of removed) {
          client.removeQueries({ queryKey: ['git', root] });
        }
        openFile.forget(removed);
        setDialog(active => (active && removed.has(active.root) ? undefined : active));
        forget(removed);
      }
      if ('toggle' in change && change.toggle === 'hide_clean_repos') setAdded(new Set());
      if ('add' in change) {
        const fresh = next.repos.filter(r => !repos.includes(r));
        setAdded(new Set(fresh));
        for (const root of fresh) sidebar.expand(root, 'staged', 'changes');
      }
      client.setQueryData(['workspace'], next);
      setNotice('');
    },
    onError: e => setNotice(message(e)),
  });
  const update = settings.mutate;
  const pendingSettings = useMutationState<MutationState<unknown, Error, Update>>({
    filters: { mutationKey: ['settings'], status: 'pending' },
  });
  const removing = new Set(
    pendingSettings.flatMap(({ variables }) =>
      variables && 'remove' in variables ? variables.remove : []
    )
  );
  const [fontSize, zoomFont] = useReducer(diffFontSize, workspace.fontSize ?? defaultFontSize);
  const lastSize = useRef(fontSize);
  useEffect(() => {
    if (fontSize === lastSize.current) return;
    lastSize.current = fontSize;
    update({ fontSize });
  }, [fontSize, update]);
  const isVisible = ({ root, status, error }: (typeof entries)[number]) =>
    !view.hide_clean_repos ||
    !!error ||
    edits.has(root) ||
    problems.has(root) ||
    (status && dirty(status));
  const visible = entries.filter(isVisible);
  const folders = Map.groupBy(visible, ({ root }) => (view.group_by_parent ? parent(root) : ''));
  const repoLabels = useMemo(
    () => (view.group_by_parent ? undefined : parentLabels(repos)),
    [repos, view.group_by_parent]
  );
  const loading = entries.some(e => e.isPending);
  const failed = entries.some(e => e.error);
  const newlyHidden = entries.some(
    entry => added.has(entry.root) && !entry.isPending && !isVisible(entry)
  );

  const activeEdit = useRef<EditSession | undefined>(editing);
  const editDirty = useRef(false);
  const editSaving = useRef(false);
  const leaving = useRef(false);
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  useLayoutEffect(() => {
    activeEdit.current = editing;
  }, [editing]);
  const onEditDirty = useCallback((changed: boolean) => {
    editDirty.current = changed;
  }, []);
  const onEditSaving = useCallback((saving: boolean) => {
    editSaving.current = saving;
  }, []);

  function latestStatus(root: string) {
    const state = client.getQueryState<Status>(statusQuery(root).queryKey);
    return state ? (state.status === 'success' ? state.data : undefined) : statusFor(root);
  }
  function show(next: Selection | null) {
    if (next) {
      sidebar.expand(next.root, next.side);
      reveal(next);
      return;
    }
    if (selected) sidebarFocusTarget(selected.root)?.focus({ preventScroll: true });
    select(null);
  }
  /** Ends an edit. Its focus moves to the diff. */
  function endEdit(next: Selection | null) {
    activeEdit.current = undefined;
    editDirty.current = false;
    editSaving.current = false;
    show(next);
    requestAnimationFrame(() => {
      if (document.activeElement === document.body)
        document.querySelector<HTMLElement>('.detail .diff-scroll')?.focus({ preventScroll: true });
    });
  }
  async function leaveEdit(
    session: EditSession,
    next: Selection | null | (() => Selection | null),
    stale = false
  ) {
    if (activeEdit.current !== session || editSaving.current || leaving.current) return false;
    const resolveNext = () => (typeof next === 'function' ? next() : next);
    if (!editDirty.current && !stale) {
      endEdit(resolveNext());
      return true;
    }
    leaving.current = true;
    flushSync(() => setConfirmingLeave(true));
    let left: boolean;
    try {
      left = await api.mayDiscard(stale);
    } finally {
      leaving.current = false;
      flushSync(() => setConfirmingLeave(false));
    }
    if (!left || activeEdit.current !== session) return false;
    endEdit(resolveNext());
    return true;
  }
  async function removeRepos(list: string[]) {
    const current = activeEdit.current;
    if (current && list.includes(current.target.root) && !(await leaveEdit(current, null))) return;
    update({ remove: list });
  }
  function finishSave(
    session: EditSession,
    action: Action,
    before: Status,
    after: Status | undefined
  ) {
    if (activeEdit.current !== session) return;
    const next = after ? advance(action, before, after) : null;
    endEdit(next ?? null);
    return next;
  }

  const callbacks: Callbacks = {
    undone: (root, draft) => {
      setDrafts(d => (d[root]?.trim() ? d : { ...d, [root]: draft }));
      sidebar.expand(root, 'staged');
    },
    notify: (root, text, source) => {
      report(root, text, source);
      if (text) sidebar.expand(root);
    },
    updated: (action, before, after) => (after ? advance(action, before, after) : undefined),
  };

  function run(cmd: PaletteCommand, fromPalette = false) {
    switch (cmd) {
      case 'preview':
        viewer.current?.toggle?.();
        return;
      case 'zoomIn':
      case 'zoomOut':
      case 'resetZoom':
        if (fromPalette || !zoomBlocked()) viewer.current?.zoom?.(cmd);
        return;
      case 'add': {
        const adding = client.getMutationCache().find({
          mutationKey: ['settings'],
          status: 'pending',
          predicate: ({ state }) => partialMatchKey([state.variables], [{ add: true }]),
        });
        if (!adding) update({ add: true });
        return;
      }
      case 'refresh':
        void refresh();
        return;
      case 'quit':
        send.quit(true);
        return;
      case 'group_by_parent':
      case 'file_tree':
      case 'hide_clean_repos':
      case 'wrap_lines':
      case 'split_diff':
        update({ toggle: cmd });
        return;
      case 'none':
      case 'all':
      case 'unstaged':
        sidebar.foldAll(cmd, entries);
    }
  }
  useShortcut('mod+k', () => {
    menuController.close();
    setPalette(true);
  });
  useEffect(() => {
    signals.command = run;
    return () => {
      delete signals.command;
    };
  });
  useEffect(() => {
    let last = Date.now();
    function onFocus() {
      if (Date.now() - last > 2500) void refresh();
      last = Date.now();
    }
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);
  return (
    <>
      <Split savedWidth={workspace.width} save={width => update({ width })}>
        <ResizablePanel id='sidebar' minSize={`${sidebarMin}px`} maxSize={`${sidebarMax}px`}>
          <aside className='sidebar'>
            <header className='titlebar electrobun-webkit-app-region-drag'>
              <h1 className='truncate'>GitIDK</h1>
              <div className='electrobun-webkit-app-region-no-drag flex items-center gap-2'>
                <button
                  type='button'
                  className='hotkey'
                  title='Open command palette'
                  aria-label='Open command palette'
                  onClick={() => setPalette(true)}
                >
                  ⌘K
                </button>
                <Tool
                  icon={Add01Icon}
                  label={labels.add}
                  onClick={() => run('add')}
                  disabled={settings.isPending}
                />
              </div>
            </header>
            <Toolbar aria-label='Expand or collapse repositories' className='folds'>
              {folds.map(({ value, label, icon, short }) => (
                <ToolbarButton key={value} title={label} onClick={() => run(value)}>
                  <Icon icon={icon} />
                  {short}
                </ToolbarButton>
              ))}
            </Toolbar>
            <Menu controller={menuController}>
              {notice && <Problem text={notice} onClose={() => setNotice('')} />}
              <div className='tree'>
                {newlyHidden && (
                  <button
                    type='button'
                    className='show-hidden'
                    onClick={() => run('hide_clean_repos')}
                  >
                    Repositories added · {labels.showClean}
                  </button>
                )}
                {repos.length > 0 && !loading && visible.length === 0 && !newlyHidden && (
                  <div className='sidebar-empty'>
                    No repositories with changes
                    <button type='button' onClick={() => run('hide_clean_repos')}>
                      {labels.showClean}
                    </button>
                  </div>
                )}
                {[...folders].map(([folder, rows]) => (
                  <div key={folder} className={folder ? 'folder' : ''}>
                    {folder && (
                      <div className='group'>
                        <button
                          type='button'
                          className='flex h-full min-w-0 flex-1 items-center gap-1.5'
                          title={folder}
                          aria-expanded={!sidebar.closedGroups[folder]}
                          onClick={e =>
                            sidebar.toggleGroups(
                              e.altKey ? [...folders.keys()] : [folder],
                              !sidebar.closedGroups[folder]
                            )
                          }
                        >
                          <Chevron open={!sidebar.closedGroups[folder]} />
                          <Icon icon={Folder01Icon} />
                          <span className='truncate'>
                            {singleLineLabel(leaf(folder) || folder)}
                          </span>
                          <span className='group-count'>{rows.length}</span>
                        </button>
                        <More group={folder} />
                      </div>
                    )}
                    {!sidebar.closedGroups[folder] &&
                      rows.map(({ root, status, error }) => {
                        const panel = sidebar.panel(root);
                        return (
                          <Repository
                            key={root}
                            root={root}
                            parentLabel={repoLabels?.get(root)}
                            showBranches={current =>
                              setDialog({ mode: 'branches', root, status: current })
                            }
                            status={status}
                            error={error?.message}
                            problems={problems.get(root)}
                            pending={progressLabel(edits.get(root))}
                            dismiss={dismiss}
                            closed={sidebar.closedFolders}
                            toggleFolder={sidebar.toggleFolder}
                            layout={panel}
                            tree={view.file_tree}
                            selected={selected?.root === root ? selected : null}
                            select={next =>
                              editing ? void leaveEdit(editing, next) : select(next)
                            }
                            draft={drafts[root] ?? ''}
                            setDraft={(text, replacing) =>
                              setDrafts(d =>
                                replacing !== undefined && d[root] !== replacing
                                  ? d
                                  : { ...d, [root]: text }
                              )
                            }
                            callbacks={callbacks}
                            toggle={(part, event) =>
                              sidebar.toggle(
                                event.altKey ? visible.map(e => e.root) : [root],
                                part,
                                !panel[part]
                              )
                            }
                          />
                        );
                      })}
                  </div>
                ))}
              </div>
              <ActionsMenu
                show={setDialog}
                repos={repos}
                notify={setNotice}
                statusFor={statusFor}
                remove={list => void removeRepos(list)}
                callbacks={callbacks}
              />
            </Menu>
          </aside>
        </ResizablePanel>
        {wide => (
          <ResizablePanel className='detail' minSize={`${diffMin}px`}>
            {editing && selected && (
              <FileEditor
                session={editing}
                status={statusFor(selected.root) ?? editing.status}
                fontSize={fontSize}
                zoomFont={zoomFont}
                setViewer={setViewer}
                split={view.split_diff && wide}
                wrap={view.wrap_lines}
                leaving={confirmingLeave}
                onDirty={onEditDirty}
                onSaving={onEditSaving}
                cancel={stale =>
                  leaveEdit(
                    editing,
                    () => survivingSide(latestStatus(selected.root), selected),
                    stale
                  )
                }
                close={() => leaveEdit(editing, null)}
                callbacks={{
                  ...callbacks,
                  updated: (action, before, after) => finishSave(editing, action, before, after),
                }}
              />
            )}
            <Activity mode={editing ? 'hidden' : 'visible'}>
              {selected ? (
                <DiffPane
                  selected={selected}
                  file={file}
                  statusFor={statusFor}
                  fontSize={fontSize}
                  zoomFont={zoomFont}
                  setViewer={setViewer}
                  split={view.split_diff && wide}
                  wrap={view.wrap_lines}
                  collapsed={view.collapse_unchanged}
                  toggle={() => update({ toggle: 'collapse_unchanged' })}
                  switchSide={show}
                  close={() => show(null)}
                  removing={removing.has(selected.root)}
                  startEdit={session => {
                    if (removing.has(session.target.root) || leaving.current || activeEdit.current)
                      return;
                    activeEdit.current = session;
                    editDirty.current = false;
                    editSaving.current = false;
                    openFile.startEdit(session);
                  }}
                  callbacks={callbacks}
                />
              ) : (
                <Empty
                  count={repos.length}
                  loading={loading}
                  failed={failed}
                  changes={entries.reduce(
                    (n, { status }) =>
                      n + (status?.staged.length ?? 0) + (status?.changes.length ?? 0),
                    0
                  )}
                  add={() => run('add')}
                />
              )}
            </Activity>
          </ResizablePanel>
        )}
      </Split>
      {dialog?.mode === 'branches' ? (
        <BranchDialog
          root={dialog.root}
          status={statusFor(dialog.root) ?? dialog.status}
          callbacks={callbacks}
          close={() => setDialog(undefined)}
        />
      ) : (
        dialog && (
          <HistoryDialog
            {...dialog}
            current={statusFor(dialog.root)}
            callbacks={callbacks}
            close={() => setDialog(undefined)}
          />
        )
      )}
      <Palette
        open={palette}
        setOpen={setPalette}
        execute={cmd => run(cmd, true)}
        view={view}
        viewerMode={viewerMode}
      />
    </>
  );
}

const emptyTitles = {
  add: 'Add a repository',
  select: 'Select a file',
  checking: 'Checking repositories…',
  error: 'Could not check all repositories',
  clean: 'No changes to review',
};

function emptyState(count: number, changes: number, loading: boolean, failed: boolean) {
  if (!count) return 'add';
  if (loading) return 'checking';
  if (changes) return 'select';
  if (failed) return 'error';
  return 'clean';
}

function Empty({
  count,
  loading,
  failed,
  changes,
  add,
}: {
  count: number;
  loading: boolean;
  failed: boolean;
  changes: number;
  add: () => void;
}) {
  const checking = useDelayed(loading);
  const [last, setLast] = useState<{ count: number; changes: number; failed: boolean }>();
  if (!loading && (last?.count !== count || last.changes !== changes || last.failed !== failed))
    setLast({ count, changes, failed });
  const waiting = loading && !checking;
  const stats = waiting ? last : { count, changes, failed };
  if (!stats || (waiting && stats.count === 0)) return null;
  const state = emptyState(stats.count, stats.changes, checking, stats.failed);
  const neutral = state === 'checking' || state === 'error';
  return (
    <div className='empty' role={checking ? 'status' : undefined}>
      <div className='electrobun-webkit-app-region-drag absolute inset-x-0 top-0 h-12' />
      <svg
        aria-hidden='true'
        width='70'
        height='70'
        viewBox='0 0 64 64'
        stroke='currentColor'
        fill='none'
        strokeLinecap='round'
        strokeLinejoin='round'
        strokeWidth='3.5'
      >
        <path d='M18 19V45M18 44c0-12 26-7 26-18' />
        <circle cx='18' cy='13' r='6' />
        <circle cx='18' cy='51' r='6' />
        <circle cx='44' cy='17' r='11' stroke='none' fill={neutral ? 'currentColor' : '#5386b1'} />
        {state === 'clean' && <path d='m39 17 3.5 3.5 6.5-7' stroke='#e0f0ff' strokeWidth='2.5' />}
        {state === 'add' && <path d='M44 12v10m-5-5h10' stroke='#e0f0ff' strokeWidth='2.5' />}
      </svg>
      <h2>{emptyTitles[state]}</h2>
      {state === 'add' ? (
        <button type='button' className='primary' onClick={add}>
          {labels.add}
        </button>
      ) : (
        <p>
          {stats.count} {stats.count === 1 ? 'repository' : 'repositories'}
          {!checking &&
            stats.changes > 0 &&
            `  ·  ${stats.changes} ${stats.changes === 1 ? 'change' : 'changes'}`}
        </p>
      )}
    </div>
  );
}

if (import.meta.env.MODE !== 'development') {
  document.addEventListener('contextmenu', event => {
    const target = event.composedPath()[0];
    if (target instanceof HTMLElement) {
      if (target.isContentEditable || target.closest('input, textarea')) return;
      if (
        target.closest(
          '[data-line], .problem pre, .markdown, .history-details pre, .history-path, .history-tips'
        ) &&
        window.getSelection()?.toString()
      )
        return;
    }
    event.preventDefault();
  });
}

createRoot(document.querySelector('#root')!).render(
  <QueryClientProvider client={client}>
    <App />
  </QueryClientProvider>
);
