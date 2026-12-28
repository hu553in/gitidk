import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useShortcut } from "@ui-sdk/react/shortcuts";
import { canUseWASM, DEFAULT_CODE_VIEW_FILE_METRICS } from "@pierre/diffs";
import { CodeView, type CodeViewHandle } from "@pierre/diffs/react";
import {
  Add01Icon,
  MinusSignIcon,
  UnfoldMoreIcon,
  UnfoldLessIcon,
  Cancel01Icon,
} from "@hugeicons/core-free-icons";
import type { Target, Status, Region, Selection, Patch } from "../model";
import { menuController } from "./ActionsMenu";
import { diffItem } from "./diffView";
import { api, message } from "./api";
import { sidebarFocusTarget, useOperations, type Callbacks } from "./operations";
import { FileIcon, FileTools, Tool, Problem, StateMark, type FileState } from "./controls";
import { fileOf, leaf, parent, rev } from "./state";

type Props = {
  target: Target;
  status: Status;
  split: boolean;
  wrap: boolean;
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
const { spacing } = DEFAULT_CODE_VIEW_FILE_METRICS;
const lineHeight = 21;
const paddingTop = 20 - spacing;
const options = {
  theme: "github-dark",
  preferredHighlighter: canUseWASM() ? "highlights" : "shiki-js",
  itemMetrics: { lineHeight },
  layout: { paddingTop, paddingBottom: 50 - spacing, gap: 0 },
  searchOptions: { disableShortcuts: true },
  onPostRender(node: HTMLElement) {
    for (const code of node.shadowRoot?.querySelectorAll<HTMLElement>("[data-code]") ?? []) {
      code.tabIndex = code.closest("[data-overflow=scroll]") ? 0 : -1;
    }
  },
  unsafeCSS: `:host { --diffs-line-height: ${lineHeight}px; }
  [data-icon-sprite] { display: none; }
  [data-diff] {
    --diffs-grid-number-column-width: calc(var(--diffs-min-number-column-width-default) + 3ch + 29px);
    --diffs-bg: #19191b;
    --diffs-bg-context-override: #19191b;
    --diffs-bg-buffer-override: #19191b;
    --diffs-bg-separator-override: #202b36;
  }
  [data-line-annotation] { z-index: 5; }
  [data-annotation-content] {
    z-index: 5;
    translate: calc(-1 * var(--diffs-grid-number-column-width)) -${lineHeight}px;
  }
  @supports (anchor-name: ident(--row sibling-index())) {
    [data-overflow=wrap] [data-content] {
      anchor-scope: all;
      & [data-line] { anchor-name: ident(--row sibling-index()); }
      & [data-line-annotation] { position-anchor: ident(--row calc(sibling-index() - 1)); }
      & [data-annotation-content] {
        position: absolute;
        position-anchor: inherit;
        top: anchor(top);
        translate: calc(-1 * var(--diffs-grid-number-column-width));
      }
    }
  }
  [data-overflow=scroll] [data-code] { min-height: calc(100cqh - ${paddingTop}px); align-content: start; }
  [data-code]:focus-visible {
    outline: var(--focus-ring);
    outline-offset: -2px;
  }`,
  themeType: "dark",
  diffIndicators: "classic",
  disableFileHeader: true,
  hunkSeparators: "line-info",
  collapsedContextThreshold: 0,
  lineDiffType: "word-alt",
  tokenizeMaxLineLength: 5000,
} as const;

let patchVersion = 0;
const versionPatch = (data: Patch) => ({ ...data, version: ++patchVersion });

function ImagePane({ src, alt }: { src: string; alt: string }) {
  const pane = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [size, setSize] = useState<"small" | "fit" | "full">("small");
  useLayoutEffect(() => {
    const box = pane.current!;
    const img = image.current!;
    function measure() {
      const fits = img.naturalWidth <= box.offsetWidth && img.naturalHeight <= box.offsetHeight;
      setSize((current) => (fits ? "small" : current === "full" ? "full" : "fit"));
    }
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    img.addEventListener("load", measure);
    return () => {
      observer.disconnect();
      img.removeEventListener("load", measure);
    };
  }, []);
  const full = size === "full";
  return (
    <div className="image-pane" ref={pane}>
      <button
        type="button"
        disabled={size === "small"}
        aria-label={size === "small" ? alt : alt + (full ? ", fit to pane" : ", show actual size")}
        aria-pressed={full}
        onClick={(event) => {
          setSize(full ? "fit" : "full");
          if (full || event.detail === 0) return;
          const img = image.current!;
          const box = pane.current!;
          const bounds = img.getBoundingClientRect();
          const paneBounds = box.getBoundingClientRect();
          const x = ((event.clientX - bounds.left) / bounds.width) * img.naturalWidth;
          const y = ((event.clientY - bounds.top) / bounds.height) * img.naturalHeight;
          const left = x - (event.clientX - paneBounds.left);
          const top = y - (event.clientY - paneBounds.top);
          requestAnimationFrame(() => box.scrollTo(left, top));
        }}
      >
        <img ref={image} src={src} alt={alt} draggable={false} />
      </button>
    </div>
  );
}

export function DiffPane({
  target,
  status,
  split,
  wrap,
  collapsed,
  toggle,
  switchSide,
  close,
  callbacks,
}: Props) {
  const { root, side, file } = target;
  const actions = useOperations(root, status, callbacks);
  const stage = side === "changes";
  const patch = useQuery({
    queryKey: ["git", root, "diff", side, file.path, file.code, file.index, file.oldPath, file.dirtyOnly],
    queryFn: () => api.patch(target),
    select: versionPatch,
    gcTime: 0,
  });
  const data = patch.isError ? undefined : patch.data;
  const [failedPreview, setFailedPreview] = useState<number>();
  const codeView = useRef<CodeViewHandle<Region, undefined>>(null);
  const container = useRef<HTMLDivElement>(null);
  const position = useRef(0);
  const returnToCode = useRef(false);
  useLayoutEffect(() => {
    if (!returnToCode.current || actions.busy || patch.isPending) return;
    returnToCode.current = false;
    if (document.activeElement !== document.body) return;
    (container.current ?? sidebarFocusTarget(root))?.focus({ preventScroll: true });
  }, [actions.busy, patch.isPending, root]);
  const parsed = useMemo(() => {
    if (!data?.raw) return;
    try {
      const item = diffItem(data, collapsed);
      if (item) return { items: [{ ...item, version: data.version }] };
    } catch (e) {
      return { error: message(e) };
    }
  }, [data, collapsed]);
  const items = parsed?.items;
  const detail = items?.[0]?.fileDiff;
  const ready = !!detail;
  useLayoutEffect(() => {
    const pane = container.current;
    if (!ready || !pane) return;
    pane.tabIndex = 0;
    pane.role = "region";
    pane.ariaLabel = "File diff";
    if (position.current)
      codeView.current?.scrollTo({ type: "position", position: position.current, behavior: "instant" });
  }, [ready]);
  useShortcut(
    ready ? "mod+f" : null,
    () => {
      menuController.close();
      codeView.current?.openSearch({ mode: "find" });
    },
    { allowInInput: false },
  );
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
      {(detail || data?.images) && data?.note && <p className="hint">{data.note}</p>}
      {patch.error ? (
        <Problem text={patch.error.message} />
      ) : parsed?.error ? (
        <Problem text={parsed.error} />
      ) : data?.images && data.version === failedPreview ? (
        <div className="diff-note">Binary file.</div>
      ) : data?.images ? (
        <div
          key={data.version}
          className="flex min-h-0 flex-1 gap-4 p-4"
          onErrorCapture={() => setFailedPreview(data.version)}
        >
          {data.images.before && (
            <ImagePane src={data.images.before} alt={"Before, " + (file.oldPath ?? file.path)} />
          )}
          {data.images.after && <ImagePane src={data.images.after} alt={"After, " + file.path} />}
        </div>
      ) : !items ? (
        <div className="diff-note">
          {patch.isPending ? "Loading diff…" : data?.note || "No textual differences."}
        </div>
      ) : (
        <CodeView<Region>
          className="diff-scroll"
          ref={codeView}
          containerRef={container}
          onScroll={(top) => {
            position.current = top;
          }}
          items={items}
          options={{
            ...options,
            diffStyle: split ? "split" : "unified",
            overflow: wrap ? "wrap" : "scroll",
          }}
          renderAnnotation={(...[{ metadata }]) => (
            <Tool
              size={14}
              className="region"
              disabled={blocked}
              label={stage ? "Stage block" : "Unstage block"}
              icon={stage ? Add01Icon : MinusSignIcon}
              onClick={(event) => {
                if (!data || blocked) return;
                returnToCode.current = event.detail === 0;
                actions.run({
                  kind: "region",
                  target,
                  revision: rev(status),
                  region: metadata,
                  raw: data.raw,
                });
              }}
            />
          )}
        />
      )}
    </>
  );
}
