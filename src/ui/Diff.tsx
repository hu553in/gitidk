import {
  Add01Icon,
  Cancel01Icon,
  MinusSignIcon,
  UnfoldLessIcon,
  UnfoldMoreIcon,
} from '@hugeicons/core-free-icons';
import {
  canUseWASM,
  DEFAULT_CODE_VIEW_FILE_METRICS,
  type FileDiffMetadata,
  type LineAnchor,
} from '@pierre/diffs';
import { CodeView, type CodeViewHandle } from '@pierre/diffs/react';
import { hashKey, skipToken, useQuery } from '@tanstack/react-query';
import { useShortcut } from '@ui-sdk/react/shortcuts';
import { type CSSProperties, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import type { Change, Patch, Region, Selection, Status, Target, Zoom } from '../model';
import { defaultFontSize } from '../sizing';
import { menuController } from './ActionsMenu';
import { api, message, statusQuery } from './api';
import { FileIcon, type FileState, FileTools, Loading, Problem, StateMark, Tool } from './controls';
import {
  diffAnchor,
  diffItem,
  fontZoomGesture,
  markdownDocuments,
  svgImages,
  zoomBlocked,
  zoomShortcut,
} from './diffView';
import { Images, type ImageZoom, ZoomPill } from './Images';
import { Markdown } from './Markdown';
import { type Callbacks, useOperations } from './operations';
import type { ViewerMode } from './Palette';
import { fileOf, leaf, parent, rev, singleLineLabel } from './state';

export type Viewer = {
  zoom: ((action: Zoom) => void) | undefined;
  preview: ViewerMode['preview'];
  toggle: (() => void) | undefined;
};
type Props = {
  fontSize: number;
  zoomFont: (action: Zoom | number) => void;
  setViewer: (viewer?: Viewer) => void;
  split: boolean;
  wrap: boolean;
  collapsed: boolean;
  toggle: () => void;
  close: () => void;
  callbacks: Callbacks;
};
const stateLabels: Record<FileState, string> = {
  staged: 'Staged',
  changes: 'Unstaged',
  conflict: 'Conflict',
};
const changeKinds: Record<string, string> = {
  A: 'Added',
  M: 'Modified',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  T: 'Type changed',
  '?': 'Untracked',
  AA: 'Both added',
  DD: 'Both deleted',
  UU: 'Both modified',
  AU: 'Added by us',
  UA: 'Added by them',
  DU: 'Deleted by us',
  UD: 'Deleted by them',
};
const { spacing } = DEFAULT_CODE_VIEW_FILE_METRICS;
const paddingTop = 20 - spacing;
const options = {
  theme: 'github-dark',
  preferredHighlighter: canUseWASM() ? 'highlights' : 'shiki-js',
  layout: { paddingTop, paddingBottom: 50 - spacing, gap: 0 },
  searchOptions: { disableShortcuts: true },
  onPostRender(node: HTMLElement) {
    for (const code of node.shadowRoot?.querySelectorAll<HTMLElement>('[data-code]') ?? []) {
      code.tabIndex = code.closest('[data-overflow=scroll]') ? 0 : -1;
    }
  },
  themeType: 'dark',
  diffIndicators: 'classic',
  disableFileHeader: true,
  hunkSeparators: 'line-info',
  collapsedContextThreshold: 0,
  lineDiffType: 'word-alt',
  tokenizeMaxLineLength: 5000,
  unsafeCSS: `[data-icon-sprite] { display: none; }
  [data-diff] {
    --diffs-grid-number-column-width: calc(var(--diffs-min-number-column-width-default) + 3ch + 29px);
    --diffs-bg: #19191b;
    --diffs-bg-context-override: #19191b;
    --diffs-bg-buffer-override: #19191b;
    --diffs-bg-separator-override: #202b36;
  }
  /* WebKit resets the horizontal scroll of a size container when its rows change.
     Size line separators from the pane instead. */
  [data-container-size] { container-type: normal; }
  [data-overflow=scroll] [data-additions] [data-gutter] [data-separator=line-info] [data-separator-wrapper] {
    width: calc(50cqi - var(--diffs-gap-inline, var(--diffs-gap-fallback)));
  }
  [data-separator] { line-height: normal; }
  [data-line-annotation] { z-index: 5; }
  [data-annotation-content] {
    z-index: 5;
    translate: calc(-1 * var(--diffs-grid-number-column-width)) calc(-1 * var(--diffs-line-height));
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
} as const;

async function loadPatch(target: Target, signal: AbortSignal) {
  const patch = await api.patch(target);
  if (signal.aborted) return null;
  const svg = svgImages(target.file.path, patch);
  const images = svg ?? patch.images;
  if (images)
    await Promise.allSettled(
      Object.values(images).map(async src => {
        if (!src) return;
        const image = new Image();
        image.src = src;
        await image.decode();
      })
    );
  return { ...patch, svg };
}

type PreparedPatch = Patch & { svg: Patch['images'] };
type VersionedPatch = PreparedPatch & { version: number };
let patchVersion = 0;
const versionPatch = (data: PreparedPatch | null) => data && { ...data, version: ++patchVersion };

export function DiffPane({
  selected,
  file,
  statusFor,
  switchSide,
  ...props
}: Props & {
  selected: Selection;
  file: Change | undefined;
  statusFor: (root: string) => Status | undefined;
  switchSide: (next: Selection) => void;
}) {
  const { root, side } = selected;
  const target = file && { root, side, file };
  const patch = useQuery({
    queryKey: ['git', root, 'diff', side, file],
    queryFn: target
      ? async ({ client, signal }) => {
          const latest = await client.query(statusQuery(root));
          const current = fileOf(latest, selected);
          if (signal.aborted || hashKey([current]) !== hashKey([file])) return null;
          return await loadPatch(target, signal);
        }
      : skipToken,
    select: versionPatch,
    gcTime: 0,
  });
  const [last, setLast] = useState<{ target: Target; data: VersionedPatch }>();
  const displayed = last?.target ?? target;
  const status = displayed && statusFor(displayed.root);
  if (target && patch.data && !patch.isError && last?.data !== patch.data)
    setLast({ target, data: patch.data });
  else if (last && (patch.isError || !status)) setLast(undefined);

  const pending = !patch.data && !patch.isError;
  const restoreStatusFocus = useRef<Selection>(undefined);
  useLayoutEffect(() => {
    if (pending || restoreStatusFocus.current !== selected) return;
    restoreStatusFocus.current = undefined;
    if (document.activeElement !== document.body) return;
    document
      .querySelector<HTMLButtonElement>('.file-header button.state-mark')
      ?.focus({ preventScroll: true });
  }, [selected, pending]);

  if (!displayed || !status) return <Loading className='diff-note'>Loading diff…</Loading>;
  return (
    <DiffView
      {...props}
      key={JSON.stringify([displayed.root, displayed.side, displayed.file.path])}
      target={displayed}
      status={status}
      data={last?.data}
      error={patch.error}
      pending={pending}
      suspend={
        !file ||
        displayed.root !== root ||
        displayed.side !== side ||
        displayed.file.path !== file.path
      }
      switchSide={(next, keyboard) => {
        restoreStatusFocus.current = keyboard ? next : undefined;
        switchSide(next);
      }}
    />
  );
}

function DiffView({
  fontSize,
  zoomFont,
  setViewer,
  target,
  status,
  data,
  error,
  pending,
  suspend,
  split,
  wrap,
  collapsed,
  toggle,
  switchSide,
  close,
  callbacks,
}: Props & {
  target: Target;
  status: Status;
  data: VersionedPatch | undefined;
  error: Error | null;
  pending: boolean;
  suspend: boolean;
  switchSide: (next: Selection, keyboard: boolean) => void;
}) {
  const { root, side, file } = target;
  const lineHeight = Math.max(19, Math.round((fontSize * 21) / defaultFontSize));
  const itemMetrics = useMemo(() => ({ lineHeight }), [lineHeight]);
  const actions = useOperations(root, status, callbacks);
  const stage = side === 'changes';
  const [failedPreview, setFailedPreview] = useState<number>();
  const codeView = useRef<CodeViewHandle<Region, undefined>>(null);
  const container = useRef<HTMLDivElement>(null);
  const position = useRef(0);
  const waiting = actions.busy || pending;
  const [showSource, setSource] = useState<boolean>();
  const failed = !!data && failedPreview === data.version;
  const svg = failed ? undefined : data?.svg;
  const source = showSource ?? !svg;
  const showingSvg = !!svg && !source;
  const parsed = useMemo(() => {
    if (!data?.raw || showingSvg) return;
    try {
      const item = diffItem(data, collapsed);
      if (item) return { items: [{ ...item, version: data.version }] };
    } catch (e) {
      return { error: message(e) };
    }
  }, [data, collapsed, showingSvg]);
  const items = parsed?.items;
  const detail = items?.[0]?.fileDiff;
  const [zoomNotice, setZoomNotice] = useState<{ source: boolean; pulse: number }>();
  const imageZoom = useRef<ImageZoom>(null);
  const viewer = useRef<HTMLDivElement>(null);
  const documents = useMemo(
    () => (data && canUseWASM() ? markdownDocuments(file.path, data, detail) : undefined),
    [data, detail, file.path]
  );
  const preview = svg ? 'SVG' : !failed && documents ? 'Markdown' : undefined;
  if (data && !preview && showSource === false) setSource(undefined);
  const activePreview = source ? undefined : preview;
  const markdown = activePreview === 'Markdown' ? documents : undefined;
  const images = failed ? undefined : activePreview === 'SVG' ? svg : data?.images;
  const showingDiff = !!detail && !images && !markdown;
  const zoomTarget = images ? 'image' : showingDiff || markdown ? 'text' : undefined;
  if (zoomNotice && (zoomTarget !== 'text' || zoomNotice.source !== source))
    setZoomNotice(undefined);
  const displaySize = markdown ? fontSize + 2 : fontSize;
  const style: CSSProperties & Record<`--diffs-${string}`, string> = {
    '--diffs-font-size': `${displaySize}px`,
    '--diffs-line-height': `${lineHeight}px`,
  };
  const zoom = useMemo(() => {
    const font = fontZoomGesture();
    return (input: Zoom | WheelEvent) => {
      if (zoomTarget === 'image') return imageZoom.current?.(input);
      const action = font(input);
      if (action === 0) return;
      zoomFont(action);
      setZoomNotice(prev => ({ source, pulse: (prev?.pulse ?? 0) + 1 }));
    };
  }, [zoomTarget, zoomFont, source]);

  useLayoutEffect(() => {
    if (pending || (!zoomTarget && !preview)) return;
    const pane = viewer.current!;
    setViewer({
      zoom: zoomTarget ? zoom : undefined,
      preview: preview && { kind: preview, source },
      toggle: preview
        ? () => {
            setSource(!source);
            requestAnimationFrame(() => {
              const image = '.image-pane button:not([aria-current="false"])';
              (container.current ?? pane.querySelector<HTMLElement>(image))?.focus({
                preventScroll: true,
              });
            });
          }
        : undefined,
    });
    function key(event: KeyboardEvent) {
      const action = zoomShortcut(event);
      if (!action || zoomBlocked()) return;
      event.preventDefault();
      zoom(action);
    }
    function wheel(event: WheelEvent) {
      if (
        !event.metaKey ||
        event.altKey ||
        event.ctrlKey ||
        !event.cancelable ||
        event.defaultPrevented ||
        !event.deltaY ||
        Math.abs(event.deltaX) > Math.abs(event.deltaY) ||
        zoomBlocked(event)
      )
        return;
      if (zoomTarget === 'text') event.preventDefault();
      zoom(event);
    }
    if (zoomTarget) {
      window.addEventListener('keydown', key);
      pane.addEventListener('wheel', wheel, { passive: false, capture: true });
    }
    return () => {
      setViewer(undefined);
      window.removeEventListener('keydown', key);
      pane.removeEventListener('wheel', wheel, true);
    };
  }, [pending, zoomTarget, preview, source, setViewer, zoom]);
  useLayoutEffect(() => {
    const pane = container.current;
    if (!showingDiff || !pane) return;
    pane.tabIndex = 0;
    pane.role = 'region';
    pane.ariaLabel = 'File diff';
    if (position.current)
      codeView.current?.scrollTo({
        type: 'position',
        position: position.current,
        behavior: 'instant',
      });
  }, [showingDiff]);

  const item = showingDiff ? items?.[0] : undefined;
  const reading = useRef<{ diff: FileDiffMetadata; anchor: LineAnchor; top: number }>(undefined);
  useLayoutEffect(() => {
    const saved = reading.current;
    reading.current = undefined;
    const view = codeView.current?.getInstance();
    if (!view || !item) return;
    if (saved && !view.isSearchOpen()) {
      const anchor = diffAnchor(saved.diff, item, saved.anchor) ?? {
        type: 'position' as const,
        position: saved.top,
      };
      if (!view.isAtScrollAnchor(anchor)) view.scrollToAnchor(anchor, 'instant');
    }
    return () => {
      if (view.isSearchOpen()) return;
      const anchor = view.captureScrollAnchor();
      if (anchor.type === 'line')
        reading.current = { diff: item.fileDiff, anchor, top: view.getScrollTop() };
    };
  }, [item]);

  useShortcut(
    !pending && detail && zoomTarget === 'text' ? 'mod+f' : null,
    () => {
      menuController.close();
      if (markdown) {
        flushSync(() => setSource(true));
        container.current?.focus({ preventScroll: true });
      }
      codeView.current?.openSearch({ mode: 'find' });
    },
    { allowInInput: false }
  );
  const blocked = waiting || !data;
  const state: FileState = file.conflict ? 'conflict' : side;
  const stateLabel = stateLabels[state];
  const changeKind = changeKinds[file.code];
  const stateTitle = changeKind ? `${stateLabel} · ${changeKind}` : stateLabel;
  const other: Selection = { root, path: file.path, side: stage ? 'staged' : 'changes' };
  const canSwitch = !!fileOf(status, other);
  const switchLabel = stage ? 'Switch to staged changes' : 'Switch to unstaged changes';
  return (
    <>
      <header className='file-header electrobun-webkit-app-region-drag'>
        <FileIcon path={file.path} />
        <strong className='truncate' title={file.path}>
          {singleLineLabel(leaf(file.path))}
        </strong>
        <span className='crumb truncate' title={root}>
          {singleLineLabel([leaf(root), parent(file.path)].filter(Boolean).join(' / '))}
        </span>
        <StateMark
          state={state}
          label={stateLabel}
          disabled={pending}
          title={canSwitch ? `${stateTitle} · ${switchLabel}` : stateTitle}
          onClick={canSwitch ? event => switchSide(other, event.detail === 0) : undefined}
        />
        <Tool
          className='electrobun-webkit-app-region-no-drag'
          icon={Cancel01Icon}
          label='Close diff'
          onClick={close}
        />
        <div className='header-tools electrobun-webkit-app-region-no-drag'>
          {showingDiff && (
            <>
              <span className='stats'>
                <b>+{detail.hunks.reduce((sum, h) => sum + h.additionLines, 0)}</b>
                <i>−{detail.hunks.reduce((sum, h) => sum + h.deletionLines, 0)}</i>
              </span>
              {!data?.compact && (
                <Tool
                  icon={collapsed ? UnfoldMoreIcon : UnfoldLessIcon}
                  label={collapsed ? 'Expand unchanged lines' : 'Collapse unchanged lines'}
                  disabled={pending}
                  onClick={toggle}
                />
              )}
            </>
          )}
          <FileTools actions={{ ...actions, busy: blocked }} target={target} header />
        </div>
      </header>
      {!markdown && (detail ?? data?.images ?? svg) && data?.note && (
        <p className='hint'>{data.note}</p>
      )}
      {failed && !data?.images && (
        <p className='hint' role='status'>
          Could not preview {documents ? 'Markdown' : 'SVG'}. Showing source.
        </p>
      )}
      <div className='viewer' ref={viewer} inert={pending && !!data && suspend}>
        {error ? (
          <Problem text={error.message} />
        ) : markdown && data ? (
          <div
            ref={container}
            className='diff-scroll markdown'
            style={style}
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- The scrollable preview needs keyboard focus.
            tabIndex={0}
            role='region'
            aria-label='Markdown preview'
          >
            <Markdown
              versions={markdown}
              target={target}
              onError={() => setFailedPreview(data.version)}
            />
          </div>
        ) : parsed?.error ? (
          <Problem text={parsed.error} />
        ) : data?.images && failed ? (
          <div className='diff-note'>Could not preview this image.</div>
        ) : images && data ? (
          <Images
            key={data.version}
            images={images}
            path={file.path}
            oldPath={file.oldPath}
            zoom={imageZoom}
            onError={() => setFailedPreview(data.version)}
          />
        ) : data ? (
          items ? (
            <CodeView<Region>
              className='diff-scroll'
              style={style}
              ref={codeView}
              containerRef={container}
              onScroll={top => {
                position.current = top;
              }}
              items={items}
              options={{
                ...options,
                itemMetrics,
                diffStyle: split ? 'split' : 'unified',
                overflow: wrap ? 'wrap' : 'scroll',
              }}
              renderAnnotation={(...[{ metadata }]) => (
                <Tool
                  size={14}
                  className='region'
                  disabled={blocked}
                  label={stage ? 'Stage block' : 'Unstage block'}
                  icon={stage ? Add01Icon : MinusSignIcon}
                  onClick={() => {
                    if (blocked) return;
                    actions.run({
                      kind: 'region',
                      target,
                      revision: rev(status),
                      region: metadata,
                      raw: data.raw,
                    });
                  }}
                />
              )}
            />
          ) : (
            <div className='diff-note' tabIndex={-1} ref={container}>
              {data.note || 'No textual differences.'}
            </div>
          )
        ) : (
          <Loading className='diff-note'>Loading diff…</Loading>
        )}
        {zoomNotice && (
          <ZoomPill
            pulse={zoomNotice.pulse}
            value={displaySize + ' px'}
            reset='Reset'
            onReset={() => zoom('resetZoom')}
          />
        )}
      </div>
    </>
  );
}
