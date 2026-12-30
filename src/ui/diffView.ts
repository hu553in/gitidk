import type { CodeViewDiffItem, FileDiffMetadata } from '@pierre/diffs';

import { isSvg } from '../media';
import type { FileVersions, Patch, Region, Zoom } from '../model';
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

export function svgImages(path: string, patch: Patch, file: FileDiffMetadata): Patch['images'] {
  if (!isSvg(path) || patch.compact || patch.sourceOnly) return;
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
    (active instanceof HTMLElement &&
      (active.isContentEditable || active.matches('input, textarea, select')))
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
