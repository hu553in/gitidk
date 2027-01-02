export type Side = 'staged' | 'changes';
export type Change = {
  path: string;
  code: string;
  oldPath?: string;
  conflict?: boolean;
  submodule?: boolean;
  index?: string;
  dirtyOnly?: boolean;
};
export type Revision = { head: string; branch: string | null; upstream?: string | undefined };
export function trackedDiscardCandidate(file: Change) {
  return (
    !file.conflict &&
    !file.submodule &&
    !file.oldPath &&
    (file.code === 'M' || file.code === 'D') &&
    /^100(644|755):[0-9a-f]+$/u.test(file.index ?? '')
  );
}
export type CommitSummary = {
  oid: string;
  short: string;
  title: string;
  author: string;
  date: string;
};
export type History = {
  head: string;
  upstream?: { name: string; oid: string; ahead: number; behind: number };
};
export type PushReview = History & {
  lease: string;
  remote: string;
  ref: string;
  upstream: NonNullable<History['upstream']>;
};
export type HistoryFilter = 'all' | 'outgoing' | 'incoming';
export type HistoryPage = { commits: CommitSummary[]; next?: number };
export type CommitDetails = {
  message: string;
  body: string;
  base: 'parent' | 'first parent' | 'root' | 'shallow boundary';
  files: Change[] | null;
};
export function changedMessage(original: string, next: string) {
  return !!next.trim() && next.trimEnd() !== original.trimEnd();
}
export type LastCommit = { title: string; short: string; message: string; published: boolean };
export type Confirm = (label: string, message: string) => boolean | Promise<boolean>;
export type Status = Revision & {
  ahead?: number;
  behind?: number;
  staged: Change[];
  changes: Change[];
};
export type Selection = { root: string; side: Side; path: string };
export type Target = { root: string; side: Side; file: Change };
export type MarkdownImages = {
  root: string;
  source: 'HEAD' | 'index' | 'working';
  path: string;
  references: string[];
};
export type FileVersions = { before?: string | undefined; after?: string | undefined };
export type Patch = {
  raw: string;
  note?: string;
  partial: boolean;
  compact?: boolean;
  sourceOnly?: boolean;
  empty?: 'before' | 'after';
  images?: FileVersions;
  edit?: { reason?: string } | undefined;
};
export type Region = {
  oldStart: number;
  newStart: number;
  oldCount: number;
  newCount: number;
};
export type Edit =
  | {
      kind: 'files';
      all?: boolean;
      root: string;
      revision: Revision;
      side: Side;
      files: Change[];
    }
  | {
      kind: 'region';
      target: Target;
      revision: Revision;
      region: Region;
      raw: string;
    }
  | {
      kind: 'commit';
      root: string;
      revision: Revision;
      files: Change[];
      message: string;
      push?: boolean;
    }
  | {
      kind: 'fetch' | 'pull' | 'push';
      root: string;
      revision: Revision;
    }
  | {
      kind: 'switch';
      root: string;
      revision: Revision;
      branch: string;
      create: boolean;
    }
  | { kind: 'branch'; root: string; revision: Revision; branch: string; oid: string }
  | { kind: 'amend'; root: string; revision: Revision; message: string; published: boolean }
  | { kind: 'forcePush'; root: string; revision: Revision; lease: string }
  | { kind: 'undo'; root: string; revision: Revision };
export type CommitResult = { head: string; warning?: string; pushFailed?: true; draft?: string };
type ActionResult = Partial<CommitResult> & { stale?: true };

export type View = {
  file_tree: boolean;
  hide_clean_repos: boolean;
  group_by_parent: boolean;
  collapse_unchanged: boolean;
  wrap_lines: boolean;
  split_diff: boolean;
};
export type Workspace = {
  repos: string[];
  view: View;
  width?: number | undefined;
  fontSize?: number | undefined;
  error?: string;
};
export type InstalledApp = 'Zed' | 'VS Code' | 'Rex';
export type Terminal = 'Terminal' | 'Rex';
export type OpenTarget =
  | {
      root: string;
      path?: string | undefined;
      app: InstalledApp | 'Finder' | 'Terminal';
      group?: never;
    }
  | { root: string; app: Terminal; group: true; path?: never };
export type Fold = 'all' | 'unstaged' | 'none';
export type Zoom = 'zoomIn' | 'zoomOut' | 'resetZoom';
export type Command =
  Fold | Zoom | 'add' | 'refresh' | Exclude<keyof View, 'collapse_unchanged'> | 'quit';
export type Update =
  | { add: true }
  | { remove: string[] }
  | { toggle: keyof View }
  | { width: number }
  | { fontSize: number };
export type Discard =
  | { kind: 'discard'; target: Target; revision: Revision }
  | { kind: 'discardTracked'; root: string; revision: Revision; files: Change[] };
export type Save = {
  kind: 'save';
  target: Target;
  revision: Revision;
  original: string;
  text: string;
};
export type Action = Edit | Discard | Save;
export type Bridge = {
  bun: {
    requests: {
      workspace: { params: undefined; response: Workspace };
      update: { params: Update; response: Workspace };
      status: { params: string; response: Status };
      branches: { params: string; response: { names: string[]; previous?: string } };
      reviewPush: { params: { root: string; revision: Revision }; response: PushReview };
      history: { params: { root: string; revision: Revision }; response: History };
      historyPage: {
        params: {
          root: string;
          history: History;
          filter: HistoryFilter;
          offset: number;
          search?: string | undefined;
        };
        response: HistoryPage;
      };
      details: { params: { root: string; oid: string }; response: CommitDetails };
      lastCommit: { params: { root: string; revision: Revision }; response: LastCommit };
      copyHash: { params: { root: string; short: boolean }; response: void };
      patch: { params: Target; response: Patch };
      editableText: { params: { root: string; path: string }; response: string | null };
      markdownImages: { params: MarkdownImages; response: (string | null)[] };
      edit: { params: Action; response: ActionResult | undefined };
      mayDiscard: { params: boolean; response: boolean };
      installedApps: { params: undefined; response: InstalledApp[] };
      open: { params: OpenTarget; response: void };
    };
    messages: {
      copy: string;
      quit: boolean;
      openExternal: string;
      unsaved: { root: string; path: string } | null;
    };
  };
  webview: {
    requests: never;
    messages: { changed: string; command: Command };
  };
};
