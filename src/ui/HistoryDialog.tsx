import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  Copy01Icon,
  Edit02Icon,
  GitBranchPlusIcon,
  Search01Icon,
  Undo02Icon,
} from '@hugeicons/core-free-icons';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { isComposing } from '@ui-sdk/core';
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from '@ui-sdk/react/dialog';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@ui-sdk/react/menu';
import { useShortcut } from '@ui-sdk/react/shortcuts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import {
  changedMessage,
  type CommitSummary,
  type History,
  type HistoryFilter,
  type PushReview,
  type Status,
} from '../model';
import { api, send } from './api';
import { FileIcon, Icon, Loading, messageShortcut, Problem, Tool, useDelayed } from './controls';
import { sidebarFocusTarget } from './openFile';
import { type Callbacks, useOperations } from './operations';
import { leaf, rev, singleLineLabel } from './state';

export type RepositoryDialog = {
  mode: 'history' | 'amend' | 'force';
  root: string;
  status: Status;
};
type Props = RepositoryDialog & {
  current: Status | undefined;
  callbacks: Callbacks;
  close: () => void;
  saved?: () => void;
};
type Actions = {
  root: string;
  status: Status;
  close: () => void;
  disabled: boolean;
  pending: boolean;
  run: ReturnType<typeof useOperations>['run'];
  dismissError: (() => void) | undefined;
};

export function HistoryDialog(props: Props) {
  const { root, status, current, mode, callbacks, close } = props;
  const { run, busy, pending, error, dismissError } = useOperations(
    root,
    status,
    callbacks,
    'dialog'
  );
  const stale =
    current?.head !== status.head ||
    current.branch !== status.branch ||
    current.upstream !== status.upstream ||
    (mode === 'force' && (current.ahead !== status.ahead || current.behind !== status.behind));
  const [editing, setEditing] = useState(false);
  const branch =
    status.branch === null
      ? `Detached HEAD (${status.head.slice(0, 8)})`
      : singleLineLabel(status.branch);
  const actions = {
    root,
    status,
    run,
    close,
    pending,
    disabled: busy || stale || (mode === 'force' && !!error),
    dismissError: mode !== 'force' && error ? dismissError : undefined,
  };
  return (
    <Dialog
      open
      dismissible={!pending}
      onOpenChange={open => {
        if (!open) close();
      }}
    >
      <DialogBackdrop className='backdrop' />
      <DialogContent
        className='palette history'
        data-mode={mode}
        initialFocus='content'
        {...(!props.saved && { finalFocus: () => sidebarFocusTarget(root) })}
      >
        <header>
          <DialogTitle>
            {mode === 'history'
              ? 'Commit history'
              : mode === 'force'
                ? 'Force push with lease'
                : 'Edit last commit message'}
          </DialogTitle>
          <span className='history-context'>
            <span className='truncate' title={singleLineLabel(root)}>
              {singleLineLabel(leaf(root))}
            </span>
            ·
            <span className='truncate' title={branch}>
              {branch}
            </span>
            {mode === 'history' &&
              (status.upstream ? (
                <>
                  →{' '}
                  <span className='truncate' title={singleLineLabel(status.upstream)}>
                    {singleLineLabel(status.upstream)}
                  </span>
                </>
              ) : (
                <>
                  · <span>No local upstream</span>
                </>
              ))}
          </span>
          <Tool icon={Cancel01Icon} label='Close' disabled={pending} onClick={close} />
        </header>
        {stale && !pending && !editing && (
          <p role='status' className='history-warning'>
            The branch changed. Reopen this dialog to review the latest commit.
          </p>
        )}
        {error && <Problem text={error.message} onClose={actions.dismissError} />}
        {mode === 'amend' ? (
          <EditMessage {...actions} saved={props.saved ?? close} />
        ) : (
          <Timeline {...actions} mode={mode} edit={() => setEditing(true)} />
        )}
        {editing && (
          <HistoryDialog {...props} mode='amend' saved={close} close={() => setEditing(false)} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function EditMessage({
  root,
  status,
  close,
  disabled,
  run,
  pending,
  saved,
  dismissError,
}: Actions & { saved: () => void }) {
  const revision = rev(status);
  const { data, error } = useQuery({
    queryKey: ['lastCommit', root, revision],
    queryFn: () => api.lastCommit({ root, revision }),
    gcTime: 0,
  });
  const [text, setText] = useState<string>();
  if (error) return <Problem text={error.message} />;
  if (!data) return <Loading>Loading last commit…</Loading>;
  const message = text ?? data.message.replace(/\r?\n$/u, '');
  const canSave = !disabled && changedMessage(data.message, message);
  const save = () =>
    run(
      { kind: 'amend', root, revision, message, published: data.published },
      { onSuccess: saved }
    );
  return (
    <div className='edit-message'>
      <p className='flex items-baseline gap-2' title={singleLineLabel(data.title)}>
        <code className='max-w-1/3 shrink-0 truncate' title={status.head}>
          {data.short}
        </code>
        <span className='truncate'>{singleLineLabel(data.title) || 'No subject'}</span>
      </p>
      {data.published && (
        <p className='history-warning' role='status'>
          A known remote branch contains this commit. Editing rewrites local history.
        </p>
      )}
      <textarea
        autoFocus
        readOnly={pending}
        aria-label='New commit message'
        rows={6}
        value={message}
        onChange={event => {
          dismissError?.();
          setText(event.target.value);
        }}
        onKeyDown={event => {
          if (messageShortcut(event) && canSave) save();
        }}
      />
      <p className='history-note'>
        Staged changes stay out of this commit. Nothing will be pushed.
      </p>
      <div className='flex justify-end gap-2'>
        <button type='button' className='secondary' disabled={pending} onClick={close}>
          Cancel
        </button>
        <button
          type='button'
          className='primary'
          disabled={!canSave}
          title='Save message (⌘Enter)'
          aria-keyshortcuts='Meta+Enter'
          onClick={save}
        >
          Save message
        </button>
      </div>
    </div>
  );
}

type TimelineProps = Actions & {
  mode: 'history' | 'force';
  edit: () => void;
};

function Timeline(props: TimelineProps) {
  const { root, status, mode } = props;
  const revision = rev(status);
  const { data, error } = useQuery<History | PushReview>({
    queryKey: [mode, root, revision],
    queryFn: () =>
      mode === 'force' ? api.reviewPush({ root, revision }) : api.history({ root, revision }),
    gcTime: 0,
  });
  if (error) return <Problem text={error.message} />;
  if (!data) return <Loading>Loading history…</Loading>;
  if ('lease' in data) {
    const { behind, oid } = data.upstream;
    return (
      <>
        <p className='history-warning' role='status'>
          This will remove {behind} {behind === 1 ? 'commit' : 'commits'} from{' '}
          <b>
            {singleLineLabel(data.remote)} → {singleLineLabel(data.ref)}
          </b>
          . Others may depend on {behind === 1 ? 'it' : 'them'}.
        </p>
        <div className='history-tips'>
          Remote <code title={oid}>{oid.slice(0, 12)}</code> → Local{' '}
          <code title={data.head}>{data.head.slice(0, 12)}</code>
        </div>
        <CommitList {...props} history={data} filter='incoming' />
      </>
    );
  }
  return <BrowseHistory {...props} history={data} />;
}

function BrowseHistory(props: TimelineProps & { history: History }) {
  const { upstream } = props.history;
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [focusFirst, setFocusFirst] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const query = text.trim();
  useShortcut(
    'mod+f',
    () => {
      input.current?.focus();
      input.current?.select();
    },
    { layer: input }
  );
  useEffect(() => {
    if (!query || query === search) return;
    const timer = setTimeout(() => setSearch(query), 200);
    return () => clearTimeout(timer);
  }, [query, search]);

  function changeSearch(value: string) {
    props.dismissError?.();
    setFocusFirst(false);
    setText(value);
    if (!value.trim()) setSearch('');
  }
  function clearSearch() {
    changeSearch('');
    input.current?.focus();
  }
  const missing = !!props.status.upstream && !upstream;
  const ranges = [
    { value: 'all', label: 'All', count: undefined },
    { value: 'outgoing', label: 'Outgoing', count: upstream?.ahead },
    { value: 'incoming', label: 'Incoming', count: upstream?.behind },
  ] as const;
  return (
    <>
      <div className='history-tools'>
        <div className='history-filters' role='group' aria-label='Commit range'>
          {ranges.map(({ value, label, count }) => (
            <button
              type='button'
              key={value}
              aria-pressed={filter === value}
              disabled={props.pending || (!upstream && value !== 'all')}
              title={!upstream && value !== 'all' ? 'No local upstream history' : undefined}
              onClick={() => {
                props.dismissError?.();
                setSearch(query);
                setFilter(value);
              }}
            >
              {label}
              {(count ?? 0) > 0 && <span className='count'>{count}</span>}
            </button>
          ))}
        </div>
        <div className='history-search'>
          <Icon icon={Search01Icon} size={14} />
          <input
            ref={input}
            autoFocus
            aria-label='Search commit messages'
            aria-keyshortcuts='Meta+F'
            placeholder='Search commit messages…'
            spellCheck={false}
            autoCorrect='off'
            readOnly={props.pending}
            value={text}
            onBlur={() => setFocusFirst(false)}
            onChange={event => changeSearch(event.target.value)}
            onKeyDown={event => {
              if (props.pending || isComposing(event)) return;
              if (event.key === 'Escape' && text) {
                event.preventDefault();
                event.stopPropagation();
                clearSearch();
              }
              if (event.key === 'ArrowDown' || event.key === 'Enter') {
                event.preventDefault();
                const first = event.currentTarget
                  .closest('.history')
                  ?.querySelector<HTMLButtonElement>('.history-list:not([inert]) .history-summary');
                if (first) first.focus();
                else {
                  setFocusFirst(true);
                  setSearch(query);
                }
              }
            }}
          />
          {text && (
            <Tool
              icon={Cancel01Icon}
              size={14}
              label='Clear search'
              disabled={props.pending}
              onClick={clearSearch}
            />
          )}
        </div>
      </div>
      {missing && (
        <p className='history-warning' role='status'>
          Upstream history is unavailable locally. Fetch and reopen to compare.
        </p>
      )}
      <CommitList
        {...props}
        filter={filter}
        search={search}
        outdated={query !== search}
        focusFirst={focusFirst}
      />
    </>
  );
}

type ListProps = TimelineProps & { outdated?: boolean; focusFirst?: boolean } & (
    | { history: PushReview; filter: 'incoming'; search?: never }
    | { history: History; filter: HistoryFilter; search: string }
  );

function CommitList(props: ListProps) {
  const { root, history, filter, search, focusFirst } = props;
  const lease = 'lease' in history ? history.lease : undefined;
  const [expanded, expand] = useState<{ page: unknown; oid: string }>();
  const list = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const { data, isFetching, isPlaceholderData, hasNextPage, fetchNextPage, error } =
    useInfiniteQuery({
      queryKey: ['commits', root, history, filter, search],
      initialPageParam: 0,
      queryFn: ({ pageParam }) =>
        api.historyPage({ root, history, filter, offset: pageParam, search }),
      getNextPageParam: page => page.next,
      placeholderData: keepPreviousData,
      gcTime: 0,
    });
  const outdated = props.outdated || isPlaceholderData;
  const ready = !!data && !outdated;
  const firstPage = data?.pages[0];
  const firstCommit = firstPage?.commits[0];
  const loading = useDelayed(isFetching);
  useEffect(() => {
    const node = more.current;
    if (!node || !hasNextPage || error || isFetching) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) void fetchNextPage({ cancelRefetch: false });
      },
      { root: node.parentElement, rootMargin: '160px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasNextPage, isFetching, error, fetchNextPage]);
  useLayoutEffect(() => {
    if (!isPlaceholderData) list.current?.scrollTo(0, 0);
  }, [isPlaceholderData]);
  useLayoutEffect(() => {
    if (focusFirst && ready)
      list.current?.querySelector<HTMLButtonElement>('.history-summary')?.focus();
  }, [focusFirst, ready]);
  return (
    <>
      <div
        ref={list}
        className={outdated && loading ? 'history-list opacity-50' : 'history-list'}
        aria-busy={isFetching && !!data}
        inert={outdated}
      >
        {data?.pages.map(page =>
          page.commits.map(commit => {
            const open = expanded?.page === firstPage && expanded?.oid === commit.oid;
            return (
              <div className='history-entry' key={commit.oid}>
                <button
                  type='button'
                  className='history-summary'
                  aria-expanded={open}
                  onClick={event => {
                    props.dismissError?.();
                    expand(open ? undefined : { page: firstPage, oid: commit.oid });
                    const row = event.currentTarget;
                    if (!open)
                      requestAnimationFrame(() => row.scrollIntoView({ block: 'nearest' }));
                  }}
                  onKeyDown={event => {
                    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                      event.preventDefault();
                      if ((event.key === 'ArrowRight') !== open) event.currentTarget.click();
                      return;
                    }
                    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
                    event.preventDefault();
                    const row = event.currentTarget.parentElement!;
                    const next =
                      event.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling;
                    if (!next && event.key === 'ArrowUp') {
                      row
                        .closest('.history')
                        ?.querySelector<HTMLInputElement>('.history-search input')
                        ?.focus();
                    } else {
                      next?.querySelector<HTMLButtonElement>('.history-summary')?.focus();
                    }
                  }}
                >
                  <Icon icon={open ? ArrowDown01Icon : ArrowRight01Icon} size={14} />
                  <span className='history-title'>
                    <strong className='truncate' title={singleLineLabel(commit.title)}>
                      {singleLineLabel(commit.title) || 'No subject'}
                    </strong>
                    <span className='history-meta'>
                      <span className='truncate' title={singleLineLabel(commit.author)}>
                        {singleLineLabel(commit.author)}
                      </span>
                      <span aria-hidden='true'>·</span>
                      <code className='truncate' title={commit.oid}>
                        {commit.short}
                      </code>
                      {commit.oid === history.head && <span className='history-head'>HEAD</span>}
                      <time title={commit.date} dateTime={commit.date}>
                        {commit.date.slice(0, 10)}
                      </time>
                    </span>
                  </span>
                </button>
                {open && <Expanded {...props} commit={commit} />}
              </div>
            );
          })
        )}
        {error && <Problem text={error.message} />}
        {!firstCommit && isFetching && (
          <p className='dialog-status' role='status'>
            {loading && (search ? 'Searching…' : 'Loading commits…')}
          </p>
        )}
        {data && !firstCommit && !isFetching && (
          <p className='dialog-status' role='status'>
            {search ? 'No matching ' : 'No '}
            {filter === 'all' ? '' : filter + ' '}commits
          </p>
        )}
        {hasNextPage && (
          <button
            type='button'
            className='secondary my-2'
            ref={more}
            aria-disabled={isFetching}
            onClick={isFetching ? undefined : () => void fetchNextPage()}
          >
            {loading ? 'Loading…' : 'Load more'}
          </button>
        )}
      </div>
      {lease && (
        <footer>
          <button
            type='button'
            className='secondary'
            disabled={props.pending}
            onClick={props.close}
          >
            Cancel
          </button>
          <button
            type='button'
            className='secondary danger'
            disabled={props.disabled || !!error || !firstCommit}
            onClick={() =>
              props.run(
                { kind: 'forcePush', root, revision: rev(props.status), lease },
                { onSuccess: props.close }
              )
            }
          >
            Force push with lease
          </button>
        </footer>
      )}
    </>
  );
}

const pathBatch = 500;

function Expanded({
  root,
  status,
  run,
  disabled,
  pending,
  close,
  edit,
  mode,
  commit,
  dismissError,
}: TimelineProps & { commit: CommitSummary }) {
  const { oid, short } = commit;
  const revision = rev(status);
  const [branch, setBranch] = useState<string>();
  const [created, setCreated] = useState('');
  const [visiblePaths, setVisiblePaths] = useState(pathBatch);
  const create = useRef<HTMLButtonElement>(null);
  function closeForm() {
    dismissError?.();
    setBranch(undefined);
    requestAnimationFrame(() => create.current?.focus());
  }
  const { data, error, isPending, isError } = useQuery({
    queryKey: ['commit', root, oid],
    queryFn: () => api.details({ root, oid }),
    gcTime: 0,
  });
  if (isPending) return <Loading className='history-details history-note'>Loading commit…</Loading>;

  const shallow =
    data?.base === 'shallow boundary' ? 'Cannot rewrite the shallow history boundary' : undefined;
  const comparison =
    data?.base === 'root'
      ? 'Root commit'
      : data?.base === 'first parent'
        ? 'Compared with first parent'
        : '';
  return (
    <div className='history-details'>
      {data?.body && <pre>{data.body}</pre>}
      <div className='history-actions'>
        <Menu>
          <MenuTrigger className='secondary'>
            <Icon icon={Copy01Icon} size={14} />
            Copy
            <Icon icon={ArrowDown01Icon} size={12} />
          </MenuTrigger>
          <MenuContent className='actions-menu' align='start' sideOffset={4}>
            <MenuItem onSelect={() => send.copy(short)}>Short hash</MenuItem>
            <MenuItem onSelect={() => send.copy(oid)}>Full hash</MenuItem>
            <MenuItem disabled={!data} onSelect={() => data && send.copy(data.message)}>
              Message
            </MenuItem>
          </MenuContent>
        </Menu>
        {mode === 'history' && (
          <button
            ref={create}
            type='button'
            className='secondary'
            disabled={disabled || branch !== undefined}
            onClick={() => {
              setCreated('');
              setBranch('');
            }}
          >
            <Icon icon={GitBranchPlusIcon} size={14} />
            Create branch…
          </button>
        )}
        {mode === 'history' && oid === status.head && status.branch !== null && (
          <>
            <button
              type='button'
              className='secondary'
              disabled={disabled || !!shallow}
              title={shallow}
              onClick={edit}
            >
              <Icon icon={Edit02Icon} size={14} />
              Edit message…
            </button>
            <button
              type='button'
              className='secondary'
              disabled={disabled || !data || data.base !== 'parent'}
              title={
                shallow ??
                (data && data.base !== 'parent'
                  ? 'Undo requires a single parent commit'
                  : undefined)
              }
              onClick={() =>
                run(
                  { kind: 'undo', root, revision },
                  {
                    onSuccess: result => {
                      if (result) close();
                    },
                  }
                )
              }
            >
              <Icon icon={Undo02Icon} size={14} />
              Undo last commit…
            </button>
          </>
        )}
      </div>
      {branch !== undefined && (
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Handle Escape for the whole form before it reaches the history dialog.
        <form
          className='history-branch'
          onKeyDown={e => {
            if (!pending && e.key === 'Escape' && !isComposing(e)) {
              e.preventDefault();
              e.stopPropagation();
              closeForm();
            }
          }}
          onSubmit={event => {
            event.preventDefault();
            const name = branch.trim();
            if (!disabled && name)
              run(
                { kind: 'branch', root, revision, oid, branch: name },
                {
                  onSuccess: () => {
                    setCreated(name);
                    closeForm();
                  },
                }
              );
          }}
        >
          <input
            autoFocus
            readOnly={disabled}
            className='min-w-0'
            aria-label='New local branch name'
            value={branch}
            placeholder='Local branch name'
            autoCorrect='off'
            spellCheck={false}
            onChange={event => {
              dismissError?.();
              setBranch(event.target.value);
            }}
          />
          <button type='button' className='secondary' disabled={pending} onClick={closeForm}>
            Cancel
          </button>
          <button
            type='submit'
            className='primary'
            disabled={disabled || !branch.trim()}
            title={'Create at ' + oid}
          >
            Create at {short.slice(0, 12)}
          </button>
        </form>
      )}
      {created && (
        <p role='status' className='history-note'>
          Created <strong>{singleLineLabel(created)}</strong> without switching branches.
        </p>
      )}
      {isError ? (
        <Problem text={error.message} />
      ) : data.base === 'shallow boundary' ? (
        <p className='history-note'>Changed paths unavailable at the shallow boundary.</p>
      ) : data.files ? (
        <div className='history-paths'>
          <p className='history-note'>
            {data.files.length > 0
              ? `${data.files.length} changed ${data.files.length === 1 ? 'path' : 'paths'}`
              : 'No changed paths'}
            {comparison && ' · ' + comparison}
          </p>
          {data.files.slice(0, visiblePaths).map(({ path, oldPath, code }) => (
            <div key={path} className='history-path'>
              <FileIcon path={path} />
              <span className='flex-1'>
                {oldPath && <span className='text-(--muted)'>{singleLineLabel(oldPath)} → </span>}
                <span className='text-(--muted)'>
                  {singleLineLabel(path.slice(0, path.lastIndexOf('/') + 1))}
                </span>
                {singleLineLabel(leaf(path))}
              </span>
              <span className='code' data-code={code}>
                {code}
              </span>
            </div>
          ))}
          {data.files.length > visiblePaths && (
            <button
              type='button'
              className='secondary justify-self-start'
              onClick={() => setVisiblePaths(n => n + pathBatch)}
            >
              Show more paths
            </button>
          )}
        </div>
      ) : (
        <p className='history-note'>
          {comparison && comparison + ' · '}
          The changed path list exceeds 1 MiB. View it in the terminal.
        </p>
      )}
    </div>
  );
}
