import { useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import {
  Add01Icon,
  MinusSignIcon,
  ArrowRight01Icon,
  ArrowDown01Icon,
  ArrowDown02Icon,
  ArrowUp02Icon,
  GitBranchIcon,
  Tick02Icon,
  TickDouble02Icon,
  Folder01Icon,
  Upload01Icon,
  RepositoryIcon,
  Alert02Icon,
  Loading02Icon,
} from "@hugeicons/core-free-icons";
import type { Change, Status, Side, Selection } from "../model";
import { labels } from "../labels";
import { More } from "./ActionsMenu";
import { FileTools, Icon, Tool, FileIcon, Problem, StateMark } from "./controls";
import { useOperations, useProgress, type Callbacks } from "./operations";
import { leaf, parent, itemPath, rev, conflicted, type Layout, changeTree, type TreeEntry } from "./state";
import { BranchDialog } from "./BranchDialog";

export function Chevron({ open }: { open: boolean }) {
  return (
    <span className="chevron">
      <Icon size={14} icon={open ? ArrowDown01Icon : ArrowRight01Icon} />
    </span>
  );
}

type Toggle = (part: keyof Layout, event: MouseEvent) => void;
type Props = {
  root: string;
  parentLabel?: string;
  status?: Status;
  error?: string;
  dismiss?: () => void;
  layout: Layout;
  tree: boolean;
  toggle: Toggle;
  selected: Selection | null;
  select: (s: Selection) => void;
  draft: string;
  setDraft: (text: string) => void;
  callbacks: Callbacks;
};
export function Repository(props: Props) {
  const [branches, setBranches] = useState(false);
  const {
    root,
    parentLabel,
    status: s,
    error,
    layout: { open },
    toggle,
  } = props;
  const progress = useProgress(root);
  const detached = s?.branch === "(detached)";
  const shortHead = s?.head.slice(0, 8) ?? "";
  const branchName = detached ? `Detached HEAD (${shortHead})` : s?.branch;
  const branchTitle = s?.upstream ? `${branchName} → ${s.upstream}` : branchName;
  return (
    <section className="repository" data-root={root}>
      <div className="repo-title row">
        <button
          type="button"
          className="repo-open flex min-w-0 flex-1 items-center"
          aria-expanded={open}
          aria-label={parentLabel ? `${leaf(root)} · ${parentLabel}` : undefined}
          onClick={(e) => toggle("open", e)}
          title={root}
        >
          <Chevron open={open} />
          <Icon icon={RepositoryIcon} />
          <span className="repo-ident">
            <span className="truncate name">{leaf(root)}</span>
            {parentLabel && <bdi className="repo-path truncate">{parentLabel}</bdi>}
          </span>
          {error && (
            <span className="warning" role="img" title="Repository error" aria-label="Repository error">
              <Icon icon={Alert02Icon} size={14} />
            </span>
          )}
        </button>
        {s && (
          <button
            type="button"
            className="branch"
            aria-haspopup="dialog"
            onClick={() => setBranches(true)}
            aria-label={progress ?? `${branchName} in ${leaf(root)}. Switch or create a branch`}
            title={progress ?? `${branchTitle} · Switch or create a branch`}
          >
            <Icon icon={progress ? Loading02Icon : GitBranchIcon} size={14} spin={!!progress} />
            <span className="truncate">{detached ? shortHead : s.branch}</span>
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
        <span className="marks">
          {s && conflicted(s) ? (
            <StateMark state="conflict" title={labels.conflicts} />
          ) : (
            !!s?.changes.length && <StateMark state="changes" title={labels.unstaged} />
          )}
          {!!s?.staged.length && <StateMark state="staged" title={labels.staged} />}
        </span>
        <More root={root} />
      </div>
      {branches && s && (
        <BranchDialog root={root} status={s} callbacks={props.callbacks} close={() => setBranches(false)} />
      )}
      {open && (
        <div className="repo-body">
          {error && <Problem text={error} onClose={props.dismiss} />}
          {s ? <Content {...props} status={s} /> : !error && <p className="hint">Loading changes…</p>}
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
  const detached = s.branch === "(detached)";
  const hasConflict = conflicted(s);
  const canCommit = !actions.busy && !!draft.trim() && s.staged.length > 0 && !hasConflict;
  const conflictTitle = hasConflict ? "Resolve conflicts before committing" : undefined;
  const upstream = !detached && s.upstream?.split("/").slice(1).join("/") === s.branch;
  const pushTitle = detached
    ? "Cannot push from a detached HEAD"
    : !s.upstream
      ? labels.noUpstream
      : upstream
        ? "Push to " + s.upstream
        : labels.upstreamMismatch + ". Push from the terminal.";
  const commit = () => actions.commit(draft, false, () => setDraft(""));
  return (
    <>
      <div className="composer">
        <textarea
          rows={1}
          aria-label={`Commit message for ${leaf(root)}`}
          value={draft}
          disabled={actions.busy}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key !== "Enter" ||
              !e.metaKey ||
              e.ctrlKey ||
              e.altKey ||
              e.shiftKey ||
              e.nativeEvent.isComposing ||
              e.keyCode === 229
            )
              return;
            e.preventDefault();
            if (!e.repeat && canCommit) commit();
          }}
          placeholder={`Commit message for ${detached ? "detached HEAD" : s.branch}`}
        />
        <div className="commit-row grid grid-cols-3 gap-1.5">
          <button
            type="button"
            className="primary"
            disabled={!canCommit}
            title={conflictTitle ?? "Commit staged changes (⌘Enter in the message field)"}
            aria-keyshortcuts="Meta+Enter"
            onClick={commit}
          >
            <Icon icon={Tick02Icon} />
            Commit
          </button>
          <button
            type="button"
            className="secondary"
            disabled={!canCommit || !upstream}
            title={conflictTitle ?? (upstream ? `Commit and push to ${s.upstream}` : pushTitle)}
            onClick={() => actions.commit(draft, true, () => setDraft(""))}
          >
            <Icon icon={TickDouble02Icon} />
            Commit +&nbsp;push
          </button>
          <button
            type="button"
            className="secondary"
            disabled={!upstream || actions.busy || !s.ahead}
            onClick={actions.push}
            title={pushTitle}
          >
            <Icon icon={Upload01Icon} />
            Push
          </button>
        </div>
      </div>
      {(["staged", "changes"] as const).map((side) => {
        const staged = side === "staged";
        const files = s[side];
        if (!files.length) return null;
        const title = staged ? labels.staged : labels.unstaged;
        const moveButton = (batch: Change[], folder?: string) => (
          <Tool
            icon={staged ? MinusSignIcon : Add01Icon}
            label={(staged ? "Unstage " : "Stage ") + (folder ? "folder " + folder : "all changes")}
            disabled={
              actions.busy ||
              batch.some((f) => f.conflict || f.path.endsWith("/")) ||
              batch.every((f) => f.dirtyOnly)
            }
            onClick={() =>
              actions.run({ kind: "files", all: true, root, side, files: batch, revision: rev(s) })
            }
          />
        );
        return (
          <div key={side} className="section">
            <div className="row section-heading">
              <button
                type="button"
                aria-expanded={layout[side]}
                className="flex items-center flex-1 gap-1.5"
                onClick={(e) => toggle(side, e)}
              >
                <Chevron open={layout[side]} />
                {title}
              </button>
              {moveButton(files)}
              <span className="count">{files.length}</span>
            </div>
            {layout[side] && (
              <FileList
                files={files}
                tree={tree}
                root={root}
                moveButton={moveButton}
                render={(file) => (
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
      {!s.staged.length && !s.changes.length && <p className="hint">No changes</p>}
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
    if (!("children" in entry)) return render(entry);
    return (
      <details className="file-folder" key={entry.path + "/"} open>
        <summary className="row" title={entry.path}>
          <Icon icon={ArrowRight01Icon} size={14} />
          <Icon icon={Folder01Icon} />
          <span className="truncate flex-1">{entry.label}</span>
          <span className="inline-tools">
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
      let folder = ref.current.closest("details");
      folder;
      folder = folder.parentElement?.closest("details") ?? null
    )
      folder.open = true;
    ref.current.scrollIntoView({ block: "nearest" });
  }, [active]);
  const { path, code, oldPath } = file;
  const label = oldPath ? `${oldPath} → ${path}` : path;
  const directory = oldPath ? `← ${oldPath}` : !tree ? parent(path) : "";
  return (
    <div className="row file" ref={ref} data-selected={active || undefined}>
      <button
        type="button"
        title={label}
        className="file-open"
        aria-current={active ? "true" : undefined}
        onClick={() => select({ root, side, path })}
      >
        <FileIcon path={path} />
        <span className="truncate">{leaf(path)}</span>
        {directory && <span className="directory truncate">{directory}</span>}
      </button>
      <div className="inline-tools">
        <FileTools target={{ root, side, file }} actions={actions} />
        <More root={root} path={itemPath(path)} />
      </div>
      <span className="code" data-code={file.conflict ? "U" : code}>
        {code === "?" ? "U" : code}
      </span>
    </div>
  );
}
