import {
  type CodeViewDiffItem,
  type CodeViewItem,
  type FileDiffMetadata,
  type LineAnchor,
  processFile,
  type SelectionSide,
} from '@pierre/diffs';

import { isSvg } from '../media';
import type { FileVersions, Patch, Region, Side, Zoom } from '../model';
import { locateRegions, parseSingleFileDiff } from '../regions';

export function markdownDocuments(
  path: string,
  patch: Patch,
  file?: FileDiffMetadata
): FileVersions | undefined {
  // oxlint-disable-next-line require-unicode-regexp -- Only ASCII case variants of the Markdown extension trigger the preview.
  if (!/\.(md|markdown)$/i.test(path) || patch.compact || patch.sourceOnly) return;
  if (patch.empty) return { [patch.empty]: '' };
  const maxLines = 5000;
  if (!file || file.deletionLines.length > maxLines || file.additionLines.length > maxLines) return;
  const before = file.type === 'new' ? undefined : file.deletionLines.join('');
  const after = file.type === 'deleted' ? undefined : file.additionLines.join('');
  for (const text of [before, after]) {
    if (!text) continue;
    if (new Blob([text]).size > 256 * 1024) return;
    const lines = text.split(/\r\n?|\n/u, maxLines + 2);
    if (lines.at(-1) === '') lines.pop();
    if (lines.length > maxLines) return;
  }
  return { before, after };
}

function svgUrl(lines: string[]) {
  const text = lines.join('');
  return text ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text) : undefined;
}

export function svgImages(path: string, patch: Patch): Patch['images'] {
  if (!isSvg(path) || patch.compact || patch.sourceOnly) return;
  let file;
  try {
    file = parseSingleFileDiff(patch.raw);
  } catch {
    return;
  }
  if (!file || file.hunks.length === 0) return;
  const before = svgUrl(file.deletionLines);
  const after = svgUrl(file.additionLines);
  if ((!before && file.type !== 'new') || (!after && file.type !== 'deleted')) return;
  return { before, after };
}

export function zoomShortcut(
  event: Pick<
    KeyboardEvent,
    | 'key'
    | 'code'
    | 'metaKey'
    | 'ctrlKey'
    | 'altKey'
    | 'shiftKey'
    | 'defaultPrevented'
    | 'isComposing'
  >
): Zoom | undefined {
  if (
    !event.metaKey ||
    event.altKey ||
    event.ctrlKey ||
    event.isComposing ||
    event.defaultPrevented
  )
    return;
  if (
    event.key === '+' ||
    event.key === '=' ||
    event.code === 'Equal' ||
    event.code === 'NumpadAdd'
  )
    return 'zoomIn';
  if (event.shiftKey) return;
  if (event.key === '-' || event.code === 'Minus' || event.code === 'NumpadSubtract')
    return 'zoomOut';
  if (event.key === '0' || event.code === 'Digit0' || event.code === 'Numpad0') return 'resetZoom';
}

export function zoomBlocked(wheel?: WheelEvent) {
  let active = wheel ? wheel.composedPath()[0] : document.activeElement;
  while (active instanceof Element && active.shadowRoot?.activeElement)
    active = active.shadowRoot.activeElement;
  return (
    !!document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]') ||
    (active instanceof HTMLElement && active.matches('input, textarea, select'))
  );
}

const epsilon = 1e-9;

export function fontZoomGesture() {
  let distance = 0;
  let last = 0;
  const steps = () => Math.round((Math.abs(distance) + epsilon) / 40);
  return (input: Zoom | Pick<WheelEvent, 'deltaMode' | 'deltaY' | 'timeStamp'>) => {
    if (typeof input === 'string' || input.deltaMode !== 0) {
      distance = 0;
      return typeof input === 'string' ? input : -Math.sign(input.deltaY);
    }
    const { deltaY, timeStamp } = input;
    if (timeStamp - last > 180 || distance * deltaY < 0) distance = 0;
    last = timeStamp;
    const before = steps();
    distance += deltaY;
    const change = steps() - before;
    return change ? -Math.sign(deltaY) * Math.min(3, change) : 0;
  };
}

export type ImageSide = keyof FileVersions;
export type Scale = 'fit' | number;
type ImageView = {
  active: ImageSide;
  before: Scale;
  after: Scale;
  pulse: Record<ImageSide, number>;
};

export function initialImageView(images: NonNullable<Patch['images']>): ImageView {
  return {
    active: images.after ? 'after' : 'before',
    before: 'fit',
    after: 'fit',
    pulse: { before: 0, after: 0 },
  };
}

const levels = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16];

export function displayScale(scale: Scale, fit: number, longest: number) {
  return scale === 'fit' ? fit : Math.max(fit, Math.min(scale, 16, 32768 / longest));
}

export function imageScale(
  action: Zoom | number,
  scale: Scale,
  fit: number,
  longest: number
): Scale {
  const current = displayScale(scale, fit, longest);
  if (typeof action === 'number') {
    const next = displayScale(current * 2 ** (-action / 300), fit, longest);
    return next <= fit + epsilon ? 'fit' : next;
  }
  if (action === 'resetZoom') return 'fit';
  if (action === 'zoomOut') return levels.findLast(s => s < current - epsilon && s > fit) ?? 'fit';
  return levels.find(s => s > current + epsilon && s * longest <= 32768) ?? scale;
}

export function zoomImage(
  view: ImageView,
  action: Zoom | number,
  { fit, longest }: { fit: number; longest: number },
  side = view.active
): ImageView {
  const scale = imageScale(action, view[side], fit, longest);
  const pulse = { ...view.pulse, [side]: view.pulse[side] + 1 };
  return { ...view, active: side, [side]: scale, pulse };
}

function lineIndex(diff: FileDiffMetadata, side: SelectionSide, line: number) {
  if (!diff.isPartial) return line - 1;
  for (const hunk of diff.hunks) {
    const start = side === 'deletions' ? hunk.deletionStart : hunk.additionStart;
    const count = side === 'deletions' ? hunk.deletionCount : hunk.additionCount;
    if (line >= start && line < start + count)
      return (
        (side === 'deletions' ? hunk.deletionLineIndex : hunk.additionLineIndex) + line - start
      );
  }
  return -1;
}

export function diffAnchor(
  before: FileDiffMetadata,
  { id, fileDiff: after }: CodeViewDiffItem<Region>,
  anchor: LineAnchor
): LineAnchor | undefined {
  const { side, lineNumber } = anchor;
  if (!side) return;
  function sameThrough(key: SelectionSide, line: number) {
    const oid = key === 'deletions' ? 'prevObjectId' : 'newObjectId';
    if (before[oid] && before[oid] === after[oid]) return true;
    if (lineIndex(before, key, line) !== line - 1 || lineIndex(after, key, line) !== line - 1)
      return false;
    const lines = key === 'deletions' ? 'deletionLines' : 'additionLines';
    if (line > before[lines].length || line > after[lines].length) return false;
    for (let i = 0; i < line; i++) if (before[lines][i] !== after[lines][i]) return false;
    return true;
  }
  if (sameThrough(side, lineNumber))
    return lineIndex(after, side, lineNumber) >= 0 ? { ...anchor, id } : undefined;

  // Stage moves index line numbers. Context also has an exact coordinate on the other side.
  const other = side === 'deletions' ? 'additions' : 'deletions';
  const [start, count, base, span] =
    side === 'deletions'
      ? (['oldStart', 'oldCount', 'newStart', 'newCount'] as const)
      : (['newStart', 'newCount', 'oldStart', 'oldCount'] as const);
  const old = locateRegions(before).findLast(({ region }) => region[start] <= lineNumber)?.region;
  const offset = old ? old[base] + old[span] - old[start] - old[count] : 0;
  if (!old || lineNumber >= old[start] + old[count]) {
    const line = lineNumber + offset;
    if (sameThrough(other, line) && lineIndex(after, other, line) >= 0)
      return { ...anchor, id, side: other, lineNumber: line };
    return;
  }
  if (!sameThrough(other, old[base] + old[span] - 1)) return;
  const kept = locateRegions(after).find(
    ({ region: r }) => r[base] === old[base] && r[span] === old[span] && r[count] === old[count]
  )?.region;
  if (!kept) return;
  const line = lineNumber + kept[start] - old[start];
  const lines = side === 'deletions' ? 'deletionLines' : 'additionLines';
  const text = before[lines][lineIndex(before, side, lineNumber)];
  if (text !== undefined && text === after[lines][lineIndex(after, side, line)])
    return { ...anchor, id, lineNumber: line };
}

export function diffItem(patch: Patch, collapsed: boolean): CodeViewDiffItem<Region> | undefined {
  const fileDiff = parseSingleFileDiff(patch.raw, collapsed && !patch.compact);
  if (!fileDiff || fileDiff.hunks.length === 0) return;
  // Pierre keeps expanded gaps by hunk index. Don't reuse them across different hunk layouts.
  const id = fileDiff.isPartial
    ? 'patch'
    : fileDiff.hunks.map(h => h.hunkSpecs).join('') + fileDiff.additionLines.length;
  return {
    id,
    type: 'diff',
    fileDiff,
    annotations: patch.partial
      ? locateRegions(fileDiff).map(({ region: metadata }) => ({
          side: metadata.oldCount ? 'deletions' : 'additions',
          lineNumber: metadata.oldCount ? metadata.oldStart : metadata.newStart,
          metadata,
        }))
      : [],
  };
}

const splitBom = (text: string) =>
  text.startsWith('\uFEFF') ? { bom: '\uFEFF', body: text.slice(1) } : { bom: '', body: text };

export const editorItemId = 'edit';
export type EditorSource = {
  /** Exact UTF-8 text on disk, including any leading BOM. */
  text: string;
  /** Leading UTF-8 BOM stripped from the editor buffer and restored on save. */
  bom: string;
  /** Editor buffer contents without any leading BOM. */
  body: string;
  /** Presentation mode and baseline key so clean refreshes update diff colors on stage/unstage. */
  key: string;
  item: CodeViewItem<undefined>;
};

let itemVersion = 0;
export const nextItemVersion = () => ++itemVersion;

export function plainEditorSource(path: string, text: string, version: number): EditorSource {
  const { bom, body } = splitBom(text);
  return {
    text,
    bom,
    body,
    key: `file\0${text}`,
    item: {
      id: editorItemId,
      edit: true,
      version,
      type: 'file',
      file: { name: path, contents: body },
    },
  };
}

/** What the editor shows: the new side of a patch, with its old side for the colors when asked. */
export function editorSource(
  path: string,
  { raw, version }: Patch & { version: number },
  colored: boolean
): EditorSource {
  const file = parseSingleFileDiff(raw);
  const text = file?.additionLines.join('') ?? '';
  const { bom, body } = splitBom(text);
  if (!colored || !file) return plainEditorSource(path, text, version);
  const fileDiff = processFile(raw, {
    oldFile: {
      name: file.prevName ?? file.name,
      contents: splitBom(file.deletionLines.join('')).body,
    },
    newFile: { name: file.name, contents: body },
    disableLineMatching: true,
  });
  return fileDiff
    ? {
        text,
        bom,
        body,
        key: `diff\0${raw}`,
        item: { id: editorItemId, edit: true, version, type: 'diff', fileDiff },
      }
    : plainEditorSource(path, text, version);
}

export function readCodeScrollLeft(pane: HTMLElement | null) {
  const columns = pane
    ?.querySelector('diffs-container')
    ?.shadowRoot?.querySelectorAll<HTMLElement>('[data-code]');
  return columns ? Math.max(0, ...Array.from(columns, el => el.scrollLeft)) : 0;
}

/** Restores horizontal scroll via the widest column so split scroll sync never clamps it back. */
export function restoreCodeScrollLeft(pane: HTMLElement | null, left: number) {
  if (!left) return;
  const columns = Array.from(
    pane
      ?.querySelector('diffs-container')
      ?.shadowRoot?.querySelectorAll<HTMLElement>('[data-code]') ?? []
  );
  const widest = columns.reduce<HTMLElement | undefined>(
    (best, col) =>
      !best || col.scrollWidth - col.clientWidth > best.scrollWidth - best.clientWidth ? col : best,
    undefined
  );
  if (widest) widest.scrollLeft = left;
}

/** First visible code line anchor when CodeView returns a position anchor at scrollTop 0. */
export function visibleLineAnchor(pane: HTMLElement | null, id: string): LineAnchor | undefined {
  const root = pane?.querySelector('diffs-container')?.shadowRoot;
  if (!pane || !root) return;
  const top = pane.getBoundingClientRect().top;
  const row = Array.from(root.querySelectorAll<HTMLElement>('[data-content] [data-line]')).find(
    el => el.getBoundingClientRect().bottom > top
  );
  if (!row) return;
  const lineNumber = Number(row.dataset['line']);
  if (!Number.isInteger(lineNumber) || lineNumber < 1) return;
  const side =
    row.dataset['lineType'] === 'change-deletion' || row.closest('[data-deletions]')
      ? 'deletions'
      : 'additions';
  return {
    type: 'line',
    id,
    side,
    lineNumber,
    viewportOffset: row.getBoundingClientRect().top - top,
  };
}

/** The same line in the editor. The new side of a staged diff is the old side of the unstaged one. */
export function editorAnchor(
  anchor: LineAnchor,
  shown: FileDiffMetadata,
  side: Side,
  { item }: EditorSource
): LineAnchor {
  if (side === 'changes') return { ...anchor, id: editorItemId };
  let { lineNumber } = anchor;
  if (anchor.side === 'deletions') {
    const region = locateRegions(shown).findLast(r => r.region.oldStart <= lineNumber)?.region;
    if (region) {
      const after = lineNumber - region.oldStart - region.oldCount;
      lineNumber = region.newStart + (after < 0 ? 0 : region.newCount + after);
    }
  }
  return {
    ...anchor,
    id: editorItemId,
    side: item.type === 'diff' ? 'deletions' : undefined,
    lineNumber: Math.max(1, Math.min(lineNumber, shown.additionLines.length)),
  };
}
