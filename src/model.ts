export type Side = "staged" | "changes";
export type Change = {
  path: string;
  code: string;
  oldPath?: string;
  conflict?: boolean;
  submodule?: boolean;
  index?: string;
  dirtyOnly?: boolean;
};
export type Revision = { head: string; branch: string; upstream?: string };
export type Status = Revision & {
  ahead: number;
  behind: number;
  staged: Change[];
  changes: Change[];
};
export type Selection = { root: string; side: Side; path: string };
export type Target = { root: string; side: Side; file: Change };
export type MarkdownImages = {
  root: string;
  source: "HEAD" | "index" | "working";
  path: string;
  references: string[];
};
export type Patch = {
  raw: string;
  note?: string;
  partial: boolean;
  compact?: boolean;
  sourceOnly?: boolean;
  empty?: "before" | "after";
  images?: { before?: string; after?: string };
};
export type Region = {
  oldStart: number;
  newStart: number;
  oldCount: number;
  newCount: number;
};
export type Edit =
  | {
      kind: "files";
      all?: boolean;
      root: string;
      revision: Revision;
      side: Side;
      files: Change[];
    }
  | {
      kind: "region";
      target: Target;
      revision: Revision;
      region: Region;
      raw: string;
    }
  | {
      kind: "commit";
      root: string;
      revision: Revision;
      files: Change[];
      message: string;
      push?: boolean;
    }
  | {
      kind: "fetch" | "pull" | "push";
      root: string;
      revision: Revision;
    }
  | {
      kind: "switch";
      root: string;
      revision: Revision;
      branch: string;
      create: boolean;
    };
export type CommitResult = { head: string; warning?: string };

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
  width?: number;
  fontSize?: number;
  error?: string;
};
export type InstalledApp = "Zed" | "VS Code" | "Rex";
export type Terminal = "Terminal" | "Rex";
export type OpenTarget =
  | { root: string; path?: string; app: InstalledApp | "Finder" | "Terminal"; group?: never }
  | { root: string; app: Terminal; group: true; path?: never };
export type Fold = "all" | "unstaged" | "none";
export type Zoom = "zoomIn" | "zoomOut" | "resetZoom";
export type Command = Fold | Zoom | "add" | "refresh" | Exclude<keyof View, "collapse_unchanged"> | "quit";
export type Update =
  { add: true } | { remove: string[] } | { toggle: keyof View } | { width: number } | { fontSize: number };
export type Discard = { kind: "discard"; target: Target; revision: Revision };
export type Action = Edit | Discard;
export type Bridge = {
  bun: {
    requests: {
      workspace: { params: undefined; response: Workspace };
      update: { params: Update; response: Workspace };
      status: { params: string; response: Status };
      branches: { params: string; response: string[] };
      copyHash: { params: { root: string; short: boolean }; response: void };
      patch: { params: Target; response: Patch };
      markdownImages: { params: MarkdownImages; response: (string | null)[] };
      edit: { params: Action; response: CommitResult | undefined };
      installedApps: { params: undefined; response: InstalledApp[] };
      open: { params: OpenTarget; response: void };
    };
    messages: { copy: string; quit: boolean; openExternal: string };
  };
  webview: {
    requests: Record<never, never>;
    messages: { changed: string; command: Command };
  };
};
