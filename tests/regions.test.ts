import { expect, test } from 'bun:test';

import { CodeViewSearchScan, DiffHunksRenderer, type FileDiffMetadata } from '@pierre/diffs';

import { parseSingleFileDiff } from '../src/regions';
import { diffItem, svgImages } from '../src/ui/diffView';

const header = 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n';

const options = { diffStyle: 'unified', collapsedContextThreshold: 0 } as const;

function find(fileDiff: FileDiffMetadata, diffStyle: 'unified' | 'split') {
  const scan = new CodeViewSearchScan(
    { text: 'needle', replaceText: '', caseSensitive: false, wholeWord: false, regex: false },
    1,
    () => ({ type: 'diff', itemId: fileDiff.name, fileDiff, diffStyle, additionsOnly: false }),
    10
  );
  while (!scan.finished) scan.advance();
  return scan.getMatches().map(({ side, lineNumber }) => [side, lineNumber]);
}

test.each(['unified', 'split'] as const)(
  'Find includes both sides and folded context in %s',
  diffStyle => {
    const raw =
      header +
      '@@ -1,1002 +1,1002 @@\n-needle before\n+needle after\n' +
      ' line\n'.repeat(1000) +
      ' needle hidden\n';
    const { fileDiff } = diffItem({ raw, partial: true }, true)!;
    expect(fileDiff.hunks[0]?.additionCount).toBe(4);
    const matches = find(fileDiff, diffStyle);
    expect(matches).toContainEqual(['deletions', 1]);
    expect(matches).toContainEqual(['additions', 1]);
    expect(matches).toContainEqual(['additions', 1002]);
  }
);

test('Block actions target the first changed row on the correct side even after folding', () => {
  const raw =
    header +
    '@@ -1,16 +1,17 @@\n-old 1\n-old 2\n+new 1\n+new 2\n' +
    ' unchanged\n'.repeat(10) +
    '-removed\n next\n+added 1\n+added 2\n end\n last\n';
  const item = diffItem({ raw, partial: true }, true)!;
  expect(item.fileDiff.hunks).toHaveLength(2);
  expect(item.annotations).toEqual([
    {
      side: 'deletions',
      lineNumber: 1,
      metadata: { oldStart: 1, newStart: 1, oldCount: 2, newCount: 2 },
    },
    {
      side: 'deletions',
      lineNumber: 13,
      metadata: { oldStart: 13, newStart: 13, oldCount: 1, newCount: 0 },
    },
    {
      side: 'additions',
      lineNumber: 14,
      metadata: { oldStart: 15, newStart: 14, oldCount: 0, newCount: 2 },
    },
  ]);
  expect(diffItem({ raw, partial: true }, false)?.annotations).toEqual(item.annotations);
  expect(diffItem({ raw, partial: false }, true)?.annotations).toEqual([]);
});

test('Find preserves file line numbers in compact context without enabling partial edits', () => {
  const raw =
    header + '@@ -997,7 +997,7 @@\n a\n b\n c\n-needle before\n+needle after\n d\n e\n f\n';
  const item = diffItem({ raw, partial: false, compact: true }, true)!;
  expect(find(item.fileDiff, 'unified')).toEqual([
    ['deletions', 1000],
    ['additions', 1000],
  ]);
  expect(item.annotations).toEqual([]);
});

test('Compact or non-UTF-8 SVG source never becomes an image, even for one hunk at the start', () => {
  const raw = header + '@@ -1 +1 @@\n-<svg/>\n+<svg></svg>\n';
  const full = { raw, partial: false };
  const file = diffItem(full, false)!.fileDiff;
  expect(svgImages('icon.svg', full, file)?.before).toStartWith('data:image/svg+xml');
  expect(svgImages('icon.svg', { ...full, compact: true }, file)).toBeUndefined();
  expect(svgImages('icon.svg', { ...full, sourceOnly: true }, file)).toBeUndefined();
  expect(svgImages('icon.txt', full, file)).toBeUndefined();
  expect(svgImages('icon.svg', full, { ...file, deletionLines: [] })).toBeUndefined();
});

test('A collapsed diff shows and expands the unchanged lines after the last block', async () => {
  const raw = header + '@@ -1,5 +1,6 @@\n+added\n first\n second\n third\n fourth\n fifth\n';
  const diff = parseSingleFileDiff(raw, true)!;
  const renderer = new DiffHunksRenderer(options);
  const html = renderer.renderFullHTML(await renderer.asyncRender(diff));
  expect(html).toContain('third');
  expect(html).not.toContain('fourth');
  expect(html).toContain('2 unmodified lines');
  renderer.expandHunk(1, 'up');
  const expanded = renderer.renderFullHTML(await renderer.asyncRender(diff));
  expect(expanded).toContain('fifth');
  expect(expanded).not.toContain('unmodified line');
  renderer.cleanUp();
});

test('Three lines after the last change fit without a separator', async () => {
  const raw = header + '@@ -1,3 +1,4 @@\n+added\n first\n second\n third\n';
  const renderer = new DiffHunksRenderer(options);
  const html = renderer.renderFullHTML(await renderer.asyncRender(parseSingleFileDiff(raw, true)!));
  expect(html).toContain('third');
  expect(html).not.toContain('unmodified line');
  renderer.cleanUp();
});

test('Replacing a final bare CR keeps the deleted line blank in a collapsed diff', async () => {
  const raw =
    header + '@@ -1,6 +1,6 @@\n 1\n 2\n 3\n 4\n 5\n-\r\n\\ No newline at end of file\n+hello\n';
  const renderer = new DiffHunksRenderer(options);
  const html = renderer.renderFullHTML(await renderer.asyncRender(parseSingleFileDiff(raw, true)!));
  expect(html).toContain('hello');
  expect(html).toContain('No newline at end of file');
  expect(html).not.toContain('undefined');
  renderer.cleanUp();
});

test.each([
  ['one line', ' fourth', '1 unmodified line'],
  ['long tail', ' fourth\n fifth\n sixth\n seventh', '4 unmodified lines'],
  ['bare CR', ' \r', '1 unmodified line'],
])('Count a hidden tail without a final newline (%s)', async (_, tail, label) => {
  const count = 3 + tail.split('\n').length;
  const raw =
    header +
    `@@ -1,${count} +1,${count + 1} @@\n+added\n first\n second\n third\n${tail}\n\\ No newline at end of file\n`;
  const renderer = new DiffHunksRenderer(options);
  const html = renderer.renderFullHTML(await renderer.asyncRender(parseSingleFileDiff(raw, true)!));
  expect(html).toContain(label);
  expect(html).toContain('third');
  renderer.cleanUp();
});
