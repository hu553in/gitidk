import { useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { canUseWASM, DEFAULT_VIRTUAL_FILE_METRICS, type DiffLineAnnotation } from "@pierre/diffs";
import { FileDiff, Virtualizer, useVirtualizer, type FileDiffProps } from "@pierre/diffs/react";
import {
  Add01Icon,
  MinusSignIcon,
  UnfoldMoreIcon,
  UnfoldLessIcon,
  Cancel01Icon,
} from "@hugeicons/core-free-icons";
import type { Target, Status, Region, Selection } from "../model";
import { locateRegions, parseSingleFileDiff } from "../regions";
import { api, message } from "./api";
import { sidebarFocusTarget, useOperations, type Callbacks } from "./operations";
import { FileIcon, FileTools, Tool, Problem, StateMark, type FileState } from "./controls";
import { fileOf, leaf, parent, rev } from "./state";

type Props = {
  target: Target;
  status: Status;
  collapsed: boolean;
  toggle: () => void;
  switchSide: (next: Selection, keyboard: boolean) => void;
  close: () => void;
  callbacks: Callbacks;
};
const stateLabels: Record<FileState, string> = {
  staged: "Staged",
  changes: "Unstaged",
  conflict: "Conflict",
};
const changeKinds: Record<string, string> = {
  A: "Added",
  M: "Modified",
  D: "Deleted",
  R: "Renamed",
  C: "Copied",
  T: "Type changed",
  "?": "Untracked",
  AA: "Both added",
  DD: "Both deleted",
  UU: "Both modified",
  AU: "Added by us",
  UA: "Added by them",
  DU: "Deleted by us",
  UD: "Deleted by them",
};
const codeArea = (node: Element | null) => node?.shadowRoot?.querySelector<HTMLElement>("[data-code]");
const metrics = {
  ...DEFAULT_VIRTUAL_FILE_METRICS,
  lineHeight: 21,
  paddingTop: 20,
  paddingBottom: 50,
};
const options = {
  theme: "github-dark",
  preferredHighlighter: canUseWASM() ? "highlights" : "shiki-js",
  onPostRender(node: HTMLElement) {
    const scroll = codeArea(node);
    if (!scroll || scroll.tabIndex === 0) return;
    scroll.tabIndex = 0;
    scroll.role = "region";
    scroll.ariaLabel = "File diff";
  },
  unsafeCSS: `:host { --diffs-line-height: ${metrics.lineHeight}px; }
  [data-diff] {
    --diffs-min-number-column-width: calc(var(--diffs-min-number-column-width-default) + 27px);
    --diffs-bg: #19191b;
    --diffs-bg-context-override: #19191b;
    --diffs-bg-buffer-override: #19191b;
    --diffs-bg-separator-override: #202b36;
  }
  [data-line-annotation] { z-index: 4; }
  [data-code]:focus-visible {
    outline: var(--focus-ring);
    outline-offset: -2px;
  }
  [data-code] {
    min-height: 100cqh;
    align-content: start;
    box-sizing: border-box;
    padding-block: ${metrics.paddingTop}px ${metrics.paddingBottom}px;
  }`,
  themeType: "dark",
  diffStyle: "unified",
  diffIndicators: "classic",
  disableFileHeader: true,
  overflow: "scroll",
  hunkSeparators: "line-info",
  collapsedContextThreshold: 0,
  lineDiffType: "word-alt",
  tokenizeMaxLineLength: 5000,
} as const;

function DiffView({
  position,
  ...props
}: FileDiffProps<Region, undefined> & { position: RefObject<number> }) {
  const virtualizer = useVirtualizer();
  useLayoutEffect(() => {
    const root = virtualizer?.getRoot();
    if (root instanceof HTMLElement) root.scrollTop = position.current;
    return () => {
      position.current = virtualizer?.getScrollTop() ?? 0;
    };
  }, [virtualizer, position]);
  return <FileDiff {...props} />;
}

export function DiffPane({ target, status, collapsed, toggle, switchSide, close, callbacks }: Props) {
  const { root, side, file } = target;
  const actions = useOperations(root, status, callbacks);
  const stage = side === "changes";
  const patch = useQuery({
    queryKey: ["git", root, "diff", side, file.path, file.code, file.index, file.oldPath, file.dirtyOnly],
    queryFn: () => api.patch(target),
    gcTime: 0,
  });
  const data = patch.isError ? undefined : patch.data;
  const position = useRef(0);
  const returnToCode = useRef(false);
  useLayoutEffect(() => {
    if (!returnToCode.current || actions.busy || patch.isPending) return;
    returnToCode.current = false;
    if (document.activeElement !== document.body) return;
    const code = codeArea(document.querySelector("diffs-container"));
    (code ?? sidebarFocusTarget(root))?.focus({ preventScroll: true });
  }, [actions.busy, patch.isPending, root]);
  const parsed = useMemo(() => {
    if (!data?.raw) return;
    try {
      const diff = parseSingleFileDiff(data.raw, collapsed);
      if (!diff?.hunks.length) return;
      const annotations: DiffLineAnnotation<Region>[] = (data.partial ? locateRegions(diff) : []).map(
        ({ region: metadata }) => ({
          side: metadata.oldCount ? "deletions" : "additions",
          lineNumber: metadata.oldCount ? metadata.oldStart : metadata.newStart,
          metadata,
        }),
      );
      const layout = diff.isPartial
        ? undefined
        : diff.hunks.map((h) => h.hunkSpecs).join("") + diff.additionLines.length;
      return { diff, annotations, layout };
    } catch (e) {
      return { error: message(e) };
    }
  }, [data, collapsed]);
  const detail = parsed?.diff;
  const blocked = patch.isPending || patch.isError || actions.busy;
  const state: FileState = file.conflict ? "conflict" : side;
  const stateLabel = stateLabels[state];
  const changeKind = changeKinds[file.code];
  const stateTitle = changeKind ? `${stateLabel} · ${changeKind}` : stateLabel;
  const other: Selection = { root, path: file.path, side: stage ? "staged" : "changes" };
  const canSwitch = !!fileOf(status, other);
  const switchLabel = stage ? "Switch to staged changes" : "Switch to unstaged changes";
  return (
    <>
      <header className="file-header electrobun-webkit-app-region-drag">
        <FileIcon path={file.path} />
        <strong className="truncate" title={file.path}>
          {leaf(file.path)}
        </strong>
        <span className="crumb truncate" title={root}>
          {[leaf(root), parent(file.path)].filter(Boolean).join(" / ")}
        </span>
        <StateMark
          state={state}
          label={stateLabel}
          title={canSwitch ? `${stateTitle} · ${switchLabel}` : stateTitle}
          onClick={canSwitch ? (event) => switchSide(other, event.detail === 0) : undefined}
        />
        <div className="header-tools electrobun-webkit-app-region-no-drag">
          {detail && (
            <>
              <span className="stats">
                <b>+{detail.hunks.reduce((sum, h) => sum + h.additionLines, 0)}</b>
                <i>−{detail.hunks.reduce((sum, h) => sum + h.deletionLines, 0)}</i>
              </span>
              {!data?.compact && (
                <Tool
                  icon={collapsed ? UnfoldMoreIcon : UnfoldLessIcon}
                  label={collapsed ? "Expand unchanged lines" : "Collapse unchanged lines"}
                  onClick={toggle}
                />
              )}
            </>
          )}
          <FileTools actions={{ ...actions, busy: blocked }} target={target} header />
          <Tool className="ml-1.5" icon={Cancel01Icon} label="Close diff" onClick={close} />
        </div>
      </header>
      {detail && data?.note && <p className="hint">{data.note}</p>}
      {patch.error ? (
        <Problem text={patch.error.message} />
      ) : parsed?.error ? (
        <Problem text={parsed.error} />
      ) : !detail ? (
        <div className="diff-note">
          {patch.isPending ? "Loading diff…" : data?.note || "No textual differences."}
        </div>
      ) : (
        <Virtualizer className="diff-scroll">
          <DiffView
            key={parsed.layout}
            position={position}
            fileDiff={detail}
            metrics={metrics}
            options={options}
            lineAnnotations={parsed.annotations}
            renderAnnotation={({ metadata }) => (
              <div className="region-anchor">
                <Tool
                  size={14}
                  className="region"
                  disabled={blocked}
                  label={stage ? "Stage block" : "Unstage block"}
                  icon={stage ? Add01Icon : MinusSignIcon}
                  onClick={(event) => {
                    returnToCode.current = event.detail === 0;
                    if (data)
                      actions.run({
                        kind: "region",
                        target,
                        revision: rev(status),
                        region: metadata,
                        raw: data.raw,
                      });
                  }}
                />
              </div>
            )}
          />
        </Virtualizer>
      )}
    </>
  );
}
