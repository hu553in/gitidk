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
import { type MouseEvent, type ReactNode, useMemo } from 'react';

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
import { rowKey } from './openFile';
import { type Callbacks, useOperations } from './operations';
import {
  batchBlocked,
  changeTree,
  conflicted,
  itemPath,
  type Layout,
  leaf,
  parent,
  type RepoProblem,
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
  problems: RepoProblem[] | undefined;
  pending: string | undefined;
  dismiss: (issue: RepoProblem) => void;
  layout: Layout;
  tree: boolean;
  closed: ReadonlySet<string>;
  toggleFolder: (key: string) => void;
  toggle: Toggle;
  selected: Selection | null;
  select: (s: Selection) => void;
  draft: string;
  setDraft: (text: string, replacing?: string) => void;
  showBranches: (status: Status) => void;
  callbacks: Callbacks;
};
export function Repository(props: Props) {
  const {
    root,
    parentLabel,
    status: s,
    error,
    problems,
    pending,
    layout: { open },
    toggle,
  } = props;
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
          {(error || problems) && (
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
            {(s.ahead ?? 0) > 0 && (
              <span>
                <Icon icon={ArrowUp02Icon} size={12} />
                {s.ahead}
              </span>
            )}
            {(s.behind ?? 0) > 0 && (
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
          {error && <Problem text={error} />}
          {problems?.map(issue => (
            <Problem key={issue.kind} text={issue.text} onClose={() => props.dismiss(issue)} />
          ))}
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
  closed,
  toggleFolder,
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
  const commit = (push = false) => actions.commit(draft, push, () => setDraft('', draft));
  return (
    <>
      <div className='composer'>
        <textarea
          rows={1}
          aria-label={`Commit message for ${leaf(root)}`}
          value={draft}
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
            onClick={() => commit()}
          >
            <Icon icon={Tick02Icon} />
            Commit
          </button>
          <button
            type='button'
            className='secondary'
            disabled={!canCommit || !!pushBlock}
            title={conflictTitle ?? pushBlock ?? `Commit and push to ${s.upstream}`}
            onClick={() => commit(true)}
          >
            <Icon icon={TickDouble02Icon} />
            Commit +&nbsp;push
          </button>
          <button
            type='button'
            className='secondary'
            disabled={!!pushBlock || actions.busy || (s.ahead ?? 0) === 0}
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
                side={side}
                closed={closed}
                toggleFolder={toggleFolder}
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

const folderKey = (root: string, side: Side, path: string) =>
  JSON.stringify([root, side, path + '/']);

function FileList({
  files,
  side,
  closed,
  toggleFolder,
  tree,
  root,
  moveButton,
  render,
}: {
  files: Change[];
  side: Side;
  closed: ReadonlySet<string>;
  toggleFolder: (key: string) => void;
  tree: boolean;
  root: string;
  moveButton: (files: Change[], folder: string) => ReactNode;
  render: (file: Change) => ReactNode;
}) {
  const rows = useMemo(() => {
    if (!tree) return files;
    return changeTree(files, path => closed.has(folderKey(root, side, path))).nodes;
  }, [files, tree, closed, root, side]);
  function row(entry: TreeEntry): ReactNode {
    if (!('children' in entry)) return render(entry);
    const key = folderKey(root, side, entry.path);
    const open = !closed.has(key);
    return (
      <div className='file-folder' data-open={open || undefined} key={entry.first + '/'}>
        <div className='row folder-row'>
          <button
            type='button'
            className='folder-open'
            title={entry.path}
            aria-expanded={open}
            onClick={() => toggleFolder(key)}
          >
            <Icon icon={ArrowRight01Icon} size={14} />
            <Icon icon={Folder01Icon} />
            <span className='flex-1 truncate'>{singleLineLabel(entry.label)}</span>
          </button>
          <span className='inline-tools'>
            {moveButton(entry.files, entry.path)}
            <More root={root} path={entry.path} folder />
          </span>
        </div>
        <div hidden={!open}>{entry.children.map(row)}</div>
      </div>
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
  const { path, code, oldPath } = file;
  const label = oldPath ? `${oldPath} → ${path}` : path;
  const directory = oldPath ? `← ${oldPath}` : tree ? '' : parent(path);
  return (
    <div
      className='row file'
      data-row={rowKey({ root, side, path })}
      data-selected={active || undefined}
    >
      <button
        type='button'
        title={label}
        className='file-open'
        aria-current={active ? 'true' : undefined}
        onClick={() => {
          if (!active) select({ root, side, path });
        }}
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
