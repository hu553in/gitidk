import { Add01Icon, Folder01Icon } from '@hugeicons/core-free-icons';
import { QueryClientProvider, useMutation, useQueries, useQuery } from '@tanstack/react-query';
import { Menu } from '@ui-sdk/react/menu';
import { Resizable, ResizableHandle, ResizablePanel } from '@ui-sdk/react/resizable';
import { useShortcut } from '@ui-sdk/react/shortcuts';
import { Toolbar, ToolbarButton } from '@ui-sdk/react/toolbar';
import {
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
import type { Action, Selection, Status, Target, Update, Workspace } from '../model';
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
import { DiffPane, type Viewer } from './Diff';
import { zoomBlocked } from './diffView';
import { HistoryDialog, type RepositoryDialog } from './HistoryDialog';
import { type Callbacks, sidebarFocusTarget, usePendingEdit } from './operations';
import { folds, Palette, type PaletteCommand, type ViewerMode } from './Palette';
import { Chevron, Repository } from './Sidebar';
import {
  afterEdit,
  dirty,
  fileOf,
  folded,
  type Layout,
  layout,
  leaf,
  parent,
  parentLabels,
  singleLineLabel,
} from './state';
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
        if (
          event.detail > 1 &&
          event.target instanceof Element &&
          event.target.closest('.file button, .move, .tool, .commit-row button')
        )
          event.stopPropagation();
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

function movedFiles(action: Action | undefined, selected: Selection | null) {
  if (!selected || (action?.kind !== 'files' && action?.kind !== 'region')) return;
  const { root, side } = action.kind === 'files' ? action : action.target;
  if (selected.root !== root || selected.side !== side) return;
  return action.kind === 'files' ? action.files : [action.target.file];
}

function WindowUI({ workspace }: { workspace: Workspace }) {
  const { repos, view } = workspace;
  const results = useQueries({ queries: repos.map(statusQuery) });
  const [selected, select] = useState<Selection | null>(null);
  const [panels, setPanels] = useState<Record<string, Layout>>({});
  const [groups, setGroups] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [palette, setPalette] = useState(false);
  const [dialog, show] = useState<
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
  const restoreStatusFocus = useRef(false);
  const settings = useMutation({
    scope: { id: 'settings' },
    mutationFn: (change: Update) => api.update(change),
    onSuccess: (next, change) => {
      if ('remove' in change) {
        const removed = new Set(change.remove);
        for (const root of removed) {
          client.removeQueries({ queryKey: ['git', root] });
        }
        select(sel => (sel && removed.has(sel.root) ? null : sel));
        show(active => (active && removed.has(active.root) ? undefined : active));
        setErrors(e =>
          Object.fromEntries(Object.entries(e).filter(([root]) => !removed.has(root)))
        );
      }
      if ('toggle' in change && change.toggle === 'hide_clean_repos') setAdded(new Set());
      if ('add' in change) {
        const fresh = next.repos.filter(r => !repos.includes(r));
        setAdded(new Set(fresh));
        setPanels(p => ({
          ...p,
          ...Object.fromEntries(fresh.map(r => [r, { ...folded, open: true }])),
        }));
        setGroups(g => ({ ...g, ...Object.fromEntries(fresh.map(r => [parent(r), false])) }));
      }
      client.setQueryData(['workspace'], next);
    },
    onError: e => setNotice(message(e)),
  });
  const update = settings.mutate;
  const [fontSize, zoomFont] = useReducer(diffFontSize, workspace.fontSize ?? defaultFontSize);
  const lastSize = useRef(fontSize);
  useEffect(() => {
    if (fontSize === lastSize.current) return;
    lastSize.current = fontSize;
    update({ fontSize });
  }, [fontSize, update]);
  const entries = results.map(({ data, error, isPending }, i) => ({
    root: repos[i]!,
    status: error ? undefined : data,
    error,
    isPending,
  }));
  const isVisible = ({ root, status }: (typeof entries)[number]) =>
    !view.hide_clean_repos || !!errors[root] || !status || dirty(status) || !!drafts[root];
  const visible = entries.filter(isVisible);
  const folders = Map.groupBy(visible, ({ root }) => (view.group_by_parent ? parent(root) : ''));
  const repoLabels = useMemo(
    () => (view.group_by_parent ? undefined : parentLabels(repos)),
    [repos, view.group_by_parent]
  );
  const loading = entries.some(e => e.isPending);
  const failed = entries.some(e => e.error);
  const newlyHidden = entries.some(entry => added.has(entry.root) && !isVisible(entry));
  const statusFor = (root: string) => entries[repos.indexOf(root)]?.status;
  const selectedStatus = selected && statusFor(selected.root);
  const file = selected && selectedStatus && fileOf(selectedStatus, selected);
  const target: Target | undefined =
    selected && file ? { root: selected.root, side: selected.side, file } : undefined;
  function switchSide(next: Selection, keyboard: boolean) {
    const { root, side } = next;
    const group = parent(root);
    if (view.group_by_parent && groups[group]) setGroups(g => ({ ...g, [group]: false }));
    setPanels(p => ({ ...p, [root]: { ...(p[root] ?? folded), open: true, [side]: true } }));
    restoreStatusFocus.current = keyboard;
    select(next);
  }
  const pending = usePendingEdit(selected?.root);
  const moving = !!movedFiles(pending, selected)?.some(f => f.path === selected?.path);
  const committing =
    selected?.side === 'changes' && (pending?.kind === 'commit' || pending?.kind === 'amend');
  if (selectedStatus && !file && !moving && !committing) select(null);
  useLayoutEffect(() => {
    const restore = restoreStatusFocus.current;
    restoreStatusFocus.current = false;
    if (!selected || !restore) return;
    document
      .querySelector<HTMLButtonElement>('.file-header button.state-mark')
      ?.focus({ preventScroll: true });
  }, [selected]);

  const callbacks: Callbacks = {
    undone: (root, draft) => {
      setDrafts(d => (d[root]?.trim() ? d : { ...d, [root]: draft }));
      setGroups(g => ({ ...g, [parent(root)]: false }));
      setPanels(p => ({ ...p, [root]: { ...(p[root] ?? folded), open: true, staged: true } }));
    },
    notify: (root, text) => {
      setErrors(e => ({ ...e, [root]: text }));
      if (text) setPanels(p => ({ ...p, [root]: { ...(p[root] ?? folded), open: true } }));
    },
    updated: (action, before, after) => {
      const files = movedFiles(action, selected);
      if (!selected || !files) return;
      const next = afterEdit(selected, files, before, after, { tree: view.file_tree });
      select(current => (current === selected ? next : current));
    },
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
      case 'add':
        update({ add: true });
        return;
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
        setGroups({});
        setPanels({});
        return;
      case 'all':
      case 'unstaged': {
        setGroups({});
        const pendingLayout = { ...folded };
        const next: Record<string, Layout> = {};
        for (const { root, isPending, status } of entries) {
          next[root] = isPending ? pendingLayout : layout(cmd, status);
          if (!isPending) continue;
          void client.query(statusQuery(root)).then(
            s => setPanels(p => (p[root] === pendingLayout ? { ...p, [root]: layout(cmd, s) } : p)),
            () => {}
          );
        }
        setPanels(next);
      }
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
              <div className='tree'>
                {notice && <Problem text={notice} onClose={() => setNotice('')} />}
                {newlyHidden && (
                  <button
                    type='button'
                    className='show-hidden'
                    onClick={() => run('hide_clean_repos')}
                  >
                    Repositories added · {labels.showClean}
                  </button>
                )}
                {repos.length > 0 && visible.length === 0 && !newlyHidden && (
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
                          aria-expanded={!groups[folder]}
                          onClick={e => {
                            const fold = !groups[folder];
                            setGroups(
                              e.altKey
                                ? Object.fromEntries([...folders.keys()].map(k => [k, fold]))
                                : { ...groups, [folder]: fold }
                            );
                          }}
                        >
                          <Chevron open={!groups[folder]} />
                          <Icon icon={Folder01Icon} />
                          <span className='truncate'>
                            {singleLineLabel(leaf(folder) || folder)}
                          </span>
                          <span className='group-count'>{rows.length}</span>
                        </button>
                        <More group={folder} />
                      </div>
                    )}
                    {!groups[folder] &&
                      rows.map(({ root, status, error }) => {
                        const panel = panels[root] ?? folded;
                        return (
                          <Repository
                            key={root}
                            root={root}
                            parentLabel={repoLabels?.get(root)}
                            showBranches={current =>
                              show({ mode: 'branches', root, status: current })
                            }
                            status={status}
                            error={error?.message || errors[root]}
                            dismiss={error ? undefined : () => callbacks.notify(root)}
                            layout={panel}
                            tree={view.file_tree}
                            selected={selected?.root === root ? selected : null}
                            select={select}
                            draft={drafts[root] ?? ''}
                            setDraft={text =>
                              setDrafts(d => {
                                if (!text && d[root] !== drafts[root]) return d;
                                return { ...d, [root]: text };
                              })
                            }
                            callbacks={callbacks}
                            toggle={(part, event) => {
                              const keys = event.altKey ? visible.map(e => e.root) : [root];
                              const value = !panel[part];
                              setPanels(p => ({
                                ...p,
                                ...Object.fromEntries(
                                  keys.map(k => [k, { ...(p[k] ?? folded), [part]: value }])
                                ),
                              }));
                            }}
                          />
                        );
                      })}
                  </div>
                ))}
              </div>
              <ActionsMenu
                show={show}
                repos={repos}
                notify={setNotice}
                statusFor={statusFor}
                remove={remove => update({ remove })}
                callbacks={callbacks}
              />
            </Menu>
          </aside>
        </ResizablePanel>
        {wide => (
          <ResizablePanel className='detail' minSize={`${diffMin}px`}>
            {target && selectedStatus ? (
              <DiffPane
                key={JSON.stringify(selected)}
                target={target}
                status={selectedStatus}
                fontSize={fontSize}
                zoomFont={zoomFont}
                setViewer={setViewer}
                split={view.split_diff && wide}
                wrap={view.wrap_lines}
                collapsed={view.collapse_unchanged}
                toggle={() => update({ toggle: 'collapse_unchanged' })}
                switchSide={switchSide}
                close={() => {
                  sidebarFocusTarget(target.root)?.focus({ preventScroll: true });
                  select(null);
                }}
                callbacks={callbacks}
              />
            ) : committing ||
              (selected && moving && (selectedStatus?.[selected.side].length ?? 0) > 0) ? (
              <Loading className='diff-note'>Loading diff…</Loading>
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
          </ResizablePanel>
        )}
      </Split>
      {dialog?.mode === 'branches' ? (
        <BranchDialog
          root={dialog.root}
          status={statusFor(dialog.root) ?? dialog.status}
          callbacks={callbacks}
          close={() => show(undefined)}
        />
      ) : (
        dialog && (
          <HistoryDialog
            {...dialog}
            current={statusFor(dialog.root)}
            callbacks={callbacks}
            close={() => show(undefined)}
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
