import { FloppyDiskIcon } from '@hugeicons/core-free-icons';
import type { LineAnchor } from '@pierre/diffs';
import { Editor, type EditorViewState } from '@pierre/diffs/edit';
import {
  CodeView,
  type CodeViewHandle,
  type EditorFactory,
  EditProvider,
} from '@pierre/diffs/react';
import { skipToken, useQuery } from '@tanstack/react-query';
import { useShortcut } from '@ui-sdk/react/shortcuts';
import { type CSSProperties, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import type { Status, Target, Zoom } from '../model';
import { menuController } from './ActionsMenu';
import { api, send } from './api';
import { FileHeader, Icon } from './controls';
import { codeViewOptions, patchQuery } from './Diff';
import {
  editorItemId,
  type EditorSource,
  editorSource,
  nextItemVersion,
  plainEditorSource,
  restoreCodeScrollLeft,
  zoomBlocked,
} from './diffView';
import { ZoomPill } from './Images';
import { type Callbacks, useOperations } from './operations';
import { fileOf } from './state';
import { useCodeSize, useZoom, type Viewer } from './zoom';

export type EditSession = {
  target: Target;
  source: EditorSource;
  status: Status;
  anchor: LineAnchor | undefined;
  scrollLeft: number;
  gutter: string | undefined;
};

const createEditor: EditorFactory<undefined, undefined> = (type, options, key) =>
  new Editor(type, options, key);
const versionCleanText = (text: string | null) =>
  text === null ? null : { text, version: nextItemVersion() };

function focusFree(viewer: HTMLElement | null) {
  const active = document.activeElement;
  return (
    !active ||
    active === document.body ||
    active === document.documentElement ||
    !!viewer?.contains(active)
  );
}

function restoreFocusBlocked() {
  const active = document.activeElement;
  return (
    !!document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]') ||
    (active instanceof HTMLElement && active.matches('input, textarea, select'))
  );
}

export function FileEditor({
  session,
  status,
  fontSize,
  zoomFont,
  setViewer,
  split,
  wrap,
  leaving,
  onDirty,
  onSaving,
  cancel,
  close,
  callbacks,
}: {
  session: EditSession;
  status: Status;
  fontSize: number;
  zoomFont: (action: Zoom | number) => void;
  setViewer: (viewer?: Viewer) => void;
  split: boolean;
  wrap: boolean;
  leaving: boolean;
  onDirty: (dirty: boolean) => void;
  onSaving: (saving: boolean) => void;
  /** Both return false when the user keeps editing. */
  cancel: (stale?: boolean) => Promise<boolean>;
  close: () => Promise<boolean>;
  callbacks: Callbacks;
}) {
  const { target, anchor, scrollLeft, gutter } = session;
  const { root, file } = target;
  const { path } = file;
  const codeView = useRef<CodeViewHandle<undefined, undefined>>(null);
  const viewer = useRef<HTMLDivElement>(null);
  const [source, setSource] = useState(session.source);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const actions = useOperations(root, status, callbacks);

  const unstaged = fileOf(status, { root, side: 'changes', path });
  const staged = fileOf(status, { root, side: 'staged', path });
  const side = unstaged ? 'changes' : 'staged';
  const current = unstaged ?? staged;
  const { data } = useQuery(patchQuery(current && { root, side, file: current }));
  const cleanDisk = useQuery({
    queryKey: ['git', root, 'file', path] as const,
    queryFn: !current && !dirty ? () => api.editableText({ root, path }) : skipToken,
    select: versionCleanText,
    gcTime: 0,
  });
  const fresh = useMemo(() => {
    if (data?.edit && !data.edit.reason) return editorSource(path, data, side === 'changes');
    if (!current && cleanDisk.data)
      return plainEditorSource(path, cleanDisk.data.text, cleanDisk.data.version);
  }, [data, path, side, current, cleanDisk.data]);
  if (!dirty && fresh && fresh.key !== source.key) setSource(fresh);

  const { itemMetrics, style: baseStyle } = useCodeSize(fontSize);
  const style: CSSProperties & Record<`--diffs-${string}`, string> = gutter
    ? { ...baseStyle, '--diffs-min-number-column-width': gutter }
    : baseStyle;
  const { zoom, pulse } = useZoom({ viewer, target: 'text', zoomFont, setViewer });
  const [initialItems] = useState(() => [session.source.item]);
  const applied = useRef(session.source);
  const started = useRef(false);
  const needCaret = useRef(false);
  const focused = useRef(false);
  const pendingScrollLeft = useRef(scrollLeft);
  const pendingView = useRef<{ text: string; state: EditorViewState } | undefined>(undefined);

  useLayoutEffect(
    () => () => {
      onSaving(false);
      onDirty(false);
      send.unsaved(null);
    },
    [onDirty, onSaving]
  );
  useLayoutEffect(() => {
    const view = codeView.current?.getInstance();
    if (anchor) view?.scrollToAnchor(anchor, 'instant');
    if (scrollLeft) restoreCodeScrollLeft(viewer.current, scrollLeft);
  }, [anchor, scrollLeft]);
  useLayoutEffect(() => {
    if (applied.current === source) return;
    applied.current = source;
    const view = codeView.current?.getInstance();
    if (!view) return;
    const editor = codeView.current?.getEditor(editorItemId);
    const saved = editor && editor.getText() === source.body ? editor.getViewState() : undefined;
    const hasSelections = (saved?.selections?.length ?? 0) > 0;
    if (saved && hasSelections) {
      pendingView.current = { text: source.body, state: saved };
    } else if (pendingView.current?.text !== source.body) {
      pendingView.current = undefined;
    }
    view.setItems([source.item]);
    view.render(true);
    const next = codeView.current?.getEditor(editorItemId);
    if (!next || next !== editor) return;
    pendingView.current = undefined;
    if (saved && hasSelections) {
      next.setViewState(saved);
      if (focused.current) next.focus({ preventScroll: true });
    } else if (focused.current && (next.getViewState().selections?.length ?? 0) === 0) {
      next.focus({ lineNumber: 'first-visible', preventScroll: true });
    }
  }, [source]);

  const { editorOptions, placeCaret } = useMemo(() => {
    const place = () => {
      if (!needCaret.current) return;
      const editor = codeView.current?.getEditor(editorItemId);
      if (!editor) return;
      if ((editor.getViewState().selections?.length ?? 0) > 0) {
        needCaret.current = false;
        return;
      }
      if (!focused.current) return;
      editor.focus({ lineNumber: 'first-visible', preventScroll: true });
      if ((editor.getViewState().selections?.length ?? 0) > 0) needCaret.current = false;
    };
    return {
      placeCaret: place,
      editorOptions: {
        onAttach(editor: Editor) {
          const initial = !started.current;
          const restoreFocus = initial || focused.current;
          const prev = pendingView.current;
          pendingView.current = undefined;
          const saved = prev && prev.text === editor.getText() ? prev.state : undefined;
          started.current = true;
          if (saved?.selections && saved.selections.length > 0) {
            pendingScrollLeft.current = 0;
            editor.setViewState(saved);
            if (!restoreFocus) return;
            queueMicrotask(() => {
              if (
                codeView.current?.getEditor(editorItemId) !== editor ||
                !focusFree(viewer.current)
              )
                return;
              editor.focus({ preventScroll: true });
            });
            return;
          }
          if (!restoreFocus) {
            pendingScrollLeft.current = 0;
            return;
          }
          if (pendingScrollLeft.current)
            restoreCodeScrollLeft(viewer.current, pendingScrollLeft.current);
          queueMicrotask(() => {
            if (!initial && !focusFree(viewer.current)) {
              pendingScrollLeft.current = 0;
              return;
            }
            if (pendingScrollLeft.current)
              restoreCodeScrollLeft(viewer.current, pendingScrollLeft.current);
            editor.focus({ lineNumber: 'first-visible', preventScroll: true });
            if ((editor.getViewState().selections?.length ?? 0) === 0) {
              needCaret.current = true;
              editor.focus({ preventScroll: true });
            }
          });
        },
        onFocus() {
          focused.current = true;
          const left = pendingScrollLeft.current;
          if (left) {
            pendingScrollLeft.current = 0;
            restoreCodeScrollLeft(viewer.current, left);
            requestAnimationFrame(() => restoreCodeScrollLeft(viewer.current, left));
          }
          place();
        },
        onBlur() {
          focused.current = false;
        },
        onRender: place,
      },
    };
  }, []);
  const locked = saving || actions.pending || leaving;
  const wasLocked = useRef(false);
  useLayoutEffect(() => {
    const was = wasLocked.current;
    wasLocked.current = locked;
    if (!locked) {
      if (was && !restoreFocusBlocked())
        codeView.current?.getEditor(editorItemId)?.focus({ preventScroll: true });
      return;
    }
    const el = viewer.current;
    if (!el) return;
    codeView.current?.getEditor(editorItemId)?.blur();
    const active = document.activeElement;
    if (active instanceof HTMLElement && el.contains(active)) active.blur();
    window.getSelection()?.removeAllRanges();
    const block = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const blockedEvents = ['beforeinput', 'keydown', 'paste', 'cut', 'drop'] as const;
    for (const type of blockedEvents) el.addEventListener(type, block, { capture: true });
    return () => {
      for (const type of blockedEvents) el.removeEventListener(type, block, { capture: true });
    };
  }, [locked]);

  const canSave = dirty && !actions.busy && !locked;
  const savingRef = useRef(false);
  async function save() {
    const text = codeView.current?.getEditor(editorItemId)?.getText();
    if (!canSave || savingRef.current || text === undefined) return;
    savingRef.current = true;
    onSaving(true);
    flushSync(() => setSaving(true));
    let stale = false;
    try {
      const result = await actions.save(target, source.text, source.bom + text);
      stale = !!result?.stale;
    } catch {
      // Error is reported in the sidebar; unlocking restores editor focus.
    } finally {
      savingRef.current = false;
      onSaving(false);
      setSaving(false);
    }
    if (stale) void cancel(true);
  }
  useShortcut('mod+s', () => void save(), {
    allowInInput: true,
    when: () => !document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]'),
  });
  useShortcut(
    'mod+f',
    () => {
      menuController.close();
      codeView.current?.openSearch({ mode: 'find' });
    },
    { allowInInput: true, when: () => !zoomBlocked() }
  );

  return (
    <>
      <FileHeader
        root={root}
        path={path}
        mark={{ state: 'editing', label: 'Editing', title: 'Editing the file on disk' }}
        close={() => void close()}
        closeDisabled={locked}
      >
        <button type='button' className='secondary' disabled={locked} onClick={() => void cancel()}>
          Cancel
        </button>
        <button
          type='button'
          className='primary move'
          title='Save file (⌘S)'
          aria-keyshortcuts='Meta+S'
          disabled={!canSave}
          onClick={() => void save()}
        >
          <Icon icon={FloppyDiskIcon} />
          Save
        </button>
      </FileHeader>
      <div className='viewer' ref={viewer} inert={locked}>
        <EditProvider createEditor={createEditor}>
          <CodeView
            ref={codeView}
            className='diff-scroll'
            style={style}
            initialItems={initialItems}
            onScroll={placeCaret}
            editorOptions={editorOptions}
            onItemEditChange={event => {
              const changed = event.file.contents !== source.body;
              setDirty(changed);
              onDirty(changed);
              send.unsaved(changed ? { root, path } : null);
            }}
            options={{
              ...codeViewOptions,
              itemMetrics,
              expandUnchanged: true,
              diffStyle: split ? 'split' : 'unified',
              overflow: wrap ? 'wrap' : 'scroll',
            }}
          />
        </EditProvider>
        {pulse !== undefined && (
          <ZoomPill
            pulse={pulse}
            value={fontSize + ' px'}
            reset='Reset'
            onReset={() => zoom('resetZoom')}
          />
        )}
      </div>
    </>
  );
}
