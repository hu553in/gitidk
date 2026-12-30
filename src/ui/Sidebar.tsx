import {
  Add01Icon,
  Alert02Icon,
  ArrowDown01Icon,
  ArrowDown02Icon,
  ArrowRight01Icon,
  ArrowUp02Icon,
  Folder01Icon,
  GitBranchIcon,
  Loading02Icon,
  MinusSignIcon,
  RepositoryIcon,
  Tick02Icon,
  TickDouble02Icon,
  Upload01Icon,
} from '@hugeicons/core-free-icons';
import { type MouseEvent, type ReactNode, useLayoutEffect, useMemo, useRef } from 'react';

import { labels } from '../labels';
import type { Change, Selection, Side, Status } from '../model';
import { More } from './ActionsMenu';
import {
  FileIcon,
  FileTools,
  Icon,
  Loading,
  messageShortcut,
  Problem,
  StateMark,
  Tool,
  useDelayed,
} from './controls';
import { type Callbacks, useOperations, useProgress } from './operations';
import {
  batchBlocked,
  changeTree,
  conflicted,
  itemPath,
  type Layout,
  leaf,
  parent,
  rev,
  singleLineLabel,
  type TreeEntry,
} from './state';

export function Chevron({ open }: { open: boolean }) {
  return (
    <span className='chevron'>
      <Icon size={14} icon={open ? ArrowDown01Icon : ArrowRight01Icon} />
    </span>
  );
}

type Toggle = (part: keyof Layout, event: MouseEvent) => void;
type Props = {
  root: string;
  parentLabel: string | undefined;
  status: Status | undefined;
  error: string | undefined;
  dismiss: (() => void) | undefined;
  layout: Layout;
  tree: boolean;
  toggle: Toggle;
  selected: Selection | null;
  select: (s: Selection) => void;
  draft: string;
  setDraft: (text: string) => void;
  showBranches: (status: Status) => void;
  callbacks: Callbacks;
};
export function Repository(props: Props) {
  const {
    root,
    parentLabel,
    status: s,
    error,
    layout: { open },
    toggle,
  } = props;
  const pending = useProgress(root);
  const progress = useDelayed(!!pending) ? pending : undefined;
  const detached = s?.branch === null;
  const shortHead = s?.head.slice(0, 8) ?? '';
  const branchName = detached ? `Detached HEAD (${shortHead})` : s?.branch;
  const branchTitle = s?.upstream ? `${branchName} → ${s.upstream}` : branchName;
  return (
    <section className='repository' data-root={root}>
      <div className='repo-title row'>
        <button
          type='button'
          className='repo-open flex min-w-0 flex-1 items-center'
          aria-expanded={open}
          aria-label={parentLabel ? `${leaf(root)} · ${parentLabel}` : undefined}
          onClick={e => toggle('open', e)}
          title={root}
        >
          <Chevron open={open} />
          <Icon icon={RepositoryIcon} />
          <span className='repo-ident'>
            <span className='name truncate'>{singleLineLabel(leaf(root))}</span>
            {parentLabel && (
              <bdi className='repo-path truncate'>{singleLineLabel(parentLabel)}</bdi>
            )}
          </span>
          {error && (
            <span
              className='warning'
              role='img'
              title='Repository error'
              aria-label='Repository error'
            >
              <Icon icon={Alert02Icon} size={14} />
            </span>
          )}
        </button>
        {s && (
          <button
            type='button'
            className='branch'
            aria-haspopup='dialog'
            onClick={() => props.showBranches(s)}
            aria-label={progress ?? `${branchName} in ${leaf(root)}. Switch or create a branch`}
            title={progress ?? `${branchTitle} · Switch or create a branch`}
          >
            <Icon icon={progress ? Loading02Icon : GitBranchIcon} size={14} spin={!!progress} />
            <span className='truncate'>
              {s.branch === null ? shortHead : singleLineLabel(s.branch)}
            </span>
            {s.ahead > 0 && (
              <span>
                <Icon icon={ArrowUp02Icon} size={12} />
                {s.ahead}
              </span>
            )}
            {s.behind > 0 && (
              <span>
                <Icon icon={ArrowDown02Icon} size={12} />
                {s.behind}
              </span>
            )}
          </button>
        )}
        <span className='marks'>
          {s && conflicted(s) ? (
            <StateMark state='conflict' title={labels.conflicts} />
          ) : (
            s && s.changes.length > 0 && <StateMark state='changes' title={labels.unstaged} />
          )}
          {s && s.staged.length > 0 && <StateMark state='staged' title={labels.staged} />}
        </span>
        <More root={root} />
      </div>
      {open && (
        <div className='repo-body'>
          {error && <Problem text={error} onClose={props.dismiss} />}
          {s && <Content {...props} status={s} />}
          {!s && !error && <Loading className='hint'>Loading changes…</Loading>}
        </div>
      )}
    </section>
  );
}

function Content({
  root,
  status: s,
  draft,
  setDraft,
  callbacks,
  layout,
  tree,
  toggle,
  selected,
  select,
}: Props & { status: Status }) {
  const actions = useOperations(root, s, callbacks);
  const detached = s.branch === null;
  const hasConflict = conflicted(s);
  const canCommit = !actions.busy && !!draft.trim() && s.staged.length > 0 && !hasConflict;
  const conflictTitle = hasConflict ? 'Resolve conflicts before committing' : undefined;
  const pushBlock = detached
    ? 'Cannot push from a detached HEAD'
    : s.upstream
      ? undefined
      : labels.noUpstream;
  const commit = () => actions.commit(draft, false, () => setDraft(''));
  return (
    <>
      <div className='composer'>
        <textarea
          rows={1}
          aria-label={`Commit message for ${leaf(root)}`}
          value={draft}
          disabled={actions.busy}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if (messageShortcut(e) && canCommit) commit();
          }}
          placeholder='Commit message'
        />
        <div className='commit-row grid grid-cols-3 gap-1.5'>
          <button
            type='button'
            className='primary'
            disabled={!canCommit}
            title={conflictTitle ?? 'Commit staged changes (⌘Enter in the message field)'}
            aria-keyshortcuts='Meta+Enter'
            onClick={commit}
          >
            <Icon icon={Tick02Icon} />
            Commit
          </button>
          <button
            type='button'
            className='secondary'
            disabled={!canCommit || !!pushBlock}
            title={conflictTitle ?? pushBlock ?? `Commit and push to ${s.upstream}`}
            onClick={() => actions.commit(draft, true, () => setDraft(''))}
          >
            <Icon icon={TickDouble02Icon} />
            Commit +&nbsp;push
          </button>
          <button
            type='button'
            className='secondary'
            disabled={!!pushBlock || actions.busy || !s.ahead}
            onClick={actions.push}
            title={pushBlock ?? `Push to ${s.upstream}`}
          >
            <Icon icon={Upload01Icon} />
            Push
          </button>
        </div>
      </div>
      {(['staged', 'changes'] as const).map(side => {
        const staged = side === 'staged';
        const files = s[side];
        if (files.length === 0) return null;
        const title = staged ? labels.staged : labels.unstaged;
        const moveButton = (batch: Change[], folder?: string) => (
          <Tool
            icon={staged ? MinusSignIcon : Add01Icon}
            label={(staged ? 'Unstage ' : 'Stage ') + (folder ? 'folder ' + folder : 'all changes')}
            disabled={actions.busy || batchBlocked(batch)}
            onClick={() =>
              actions.run({ kind: 'files', all: true, root, side, files: batch, revision: rev(s) })
            }
          />
        );
        return (
          <div key={side} className='section'>
            <div className='row section-heading'>
              <button
                type='button'
                aria-expanded={layout[side]}
                className='flex flex-1 items-center gap-1.5'
                onClick={e => toggle(side, e)}
              >
                <Chevron open={layout[side]} />
                {title}
              </button>
              {moveButton(files)}
              <span className='count'>{files.length}</span>
            </div>
            {layout[side] && (
              <FileList
                files={files}
                tree={tree}
                root={root}
                moveButton={moveButton}
                render={file => (
                  <FileRow
                    key={file.path}
                    {...{ file, side, root, actions, select, tree }}
                    active={selected?.side === side && selected.path === file.path}
                  />
                )}
              />
            )}
          </div>
        );
      })}
      {s.staged.length === 0 && s.changes.length === 0 && <p className='hint'>No changes</p>}
    </>
  );
}

function FileList({
  files,
  tree,
  root,
  moveButton,
  render,
}: {
  files: Change[];
  tree: boolean;
  root: string;
  moveButton: (files: Change[], folder: string) => ReactNode;
  render: (file: Change) => ReactNode;
}) {
  const rows = useMemo(() => (tree ? changeTree(files).nodes : files), [files, tree]);
  function row(entry: TreeEntry): ReactNode {
    if (!('children' in entry)) return render(entry);
    return (
      <details className='file-folder' key={entry.path + '/'} open>
        <summary className='row' title={entry.path}>
          <Icon icon={ArrowRight01Icon} size={14} />
          <Icon icon={Folder01Icon} />
          <span className='flex-1 truncate'>{singleLineLabel(entry.label)}</span>
          <span className='inline-tools'>
            {moveButton(entry.files, entry.path)}
            <More root={root} path={entry.path} folder />
          </span>
        </summary>
        {entry.children.map(row)}
      </details>
    );
  }
  return rows.map(row);
}

function FileRow({
  file,
  side,
  root,
  active,
  tree,
  actions,
  select,
}: {
  file: Change;
  side: Side;
  root: string;
  active: boolean;
  tree: boolean;
  actions: ReturnType<typeof useOperations>;
  select: (s: Selection) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!active || !ref.current) return;
    for (
      let folder = ref.current.closest('details');
      folder;
      folder = folder.parentElement?.closest('details') ?? null
    )
      folder.open = true;
    ref.current.scrollIntoView({ block: 'nearest' });
  }, [active]);
  const { path, code, oldPath } = file;
  const label = oldPath ? `${oldPath} → ${path}` : path;
  const directory = oldPath ? `← ${oldPath}` : tree ? '' : parent(path);
  return (
    <div className='row file' ref={ref} data-selected={active || undefined}>
      <button
        type='button'
        title={label}
        className='file-open'
        aria-current={active ? 'true' : undefined}
        onClick={() => select({ root, side, path })}
      >
        <FileIcon path={path} />
        <span className='truncate'>{singleLineLabel(leaf(path))}</span>
        {directory && <span className='directory truncate'>{singleLineLabel(directory)}</span>}
      </button>
      <div className='inline-tools'>
        <FileTools target={{ root, side, file }} actions={actions} />
        <More root={root} path={itemPath(path)} />
      </div>
      <span className='code' data-code={file.conflict ? 'U' : code}>
        {code === '?' ? 'U' : code}
      </span>
    </div>
  );
}
