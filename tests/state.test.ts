import { expect, test } from 'bun:test';

import type { Selection, Status } from '../src/model';
import { diffFontSize } from '../src/sizing';
import {
  displayScale,
  editorAnchor,
  editorItemId,
  editorSource,
  fontZoomGesture,
  imageScale,
  initialImageView,
  type Scale,
  zoomImage,
  zoomShortcut,
} from '../src/ui/diffView';
import {
  afterEdit,
  changeTree,
  covers,
  fileEdit,
  layout,
  parent,
  parentLabels,
  recovered,
  renamedSelection,
  replaces,
  rev,
  singleLineLabel,
  survivingSide,
} from '../src/ui/state';

test('Code zoom follows total pixel movement across wheel events', () => {
  function size(...deltas: number[]) {
    const gesture = fontZoomGesture();
    return deltas.reduce(
      (current, deltaY, timeStamp) =>
        diffFontSize(current, gesture({ deltaY, timeStamp, deltaMode: 0 })),
      12.5
    );
  }
  expect(size(-48)).toBe(13.5);
  expect(size(-24, -24)).toBe(13.5);
  expect(size(-60)).toBe(14.5);
  expect(size(...Array.from({ length: 7 }, () => -60 / 7))).toBe(14.5);
  expect(size(-120)).toBe(15.5);
  expect(size(-40, -40, -40)).toBe(15.5);
  expect(size(...Array.from({ length: 8 }, () => -40))).toBe(20.5);
  expect(size(-500)).toBe(15.5);
});

test('Commands, pauses and direction changes start a fresh code zoom gesture', () => {
  const gesture = fontZoomGesture();
  const wheel = (deltaY: number, timeStamp: number, deltaMode = 0) =>
    gesture({ deltaY, timeStamp, deltaMode });
  expect(wheel(15, 0)).toBe(0);
  expect(gesture('resetZoom')).toBe('resetZoom');
  expect(wheel(15, 10)).toBe(0);
  expect(wheel(15, 300)).toBe(0);
  expect(wheel(-24, 310)).toBe(1);
  expect(wheel(3, 320, 1)).toBe(-1);
});

test('Image zoom starts at Fit, skips smaller levels and stops at both ends', () => {
  let scale: Scale = 'fit';
  const steps = [];
  for (let n = 0; n < 13; n++) {
    scale = imageScale('zoomIn', scale, 0.18, 2048);
    steps.push(scale);
  }
  expect(steps).toEqual([0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 16]);
  expect(imageScale('zoomIn', 'fit', 1, 16)).toBe(1.5);
  expect(imageScale('zoomIn', 'fit', 0.55, 1024)).toBe(0.75);
  expect(imageScale('zoomOut', 0.75, 0.55, 1024)).toBe('fit');
  expect(imageScale('zoomOut', 'fit', 0.55, 1024)).toBe('fit');
  expect(imageScale('resetZoom', 4, 0.55, 1024)).toBe('fit');
  expect(imageScale('zoomIn', 8, 0.1, 4096)).toBe(8);
  expect(displayScale(16, 0.1, 4096)).toBe(8);
  expect(displayScale(0.25, 0.7, 1024)).toBe(0.7);
});

test('Equal images zoom independently and commands follow the last active side', () => {
  const box = { fit: 0.5, longest: 1024 };
  let view = initialImageView({ before: 'same', after: 'same' });
  view = zoomImage(view, 'zoomIn', box);
  expect(view).toMatchObject({ active: 'after', before: 'fit', after: 0.75 });
  view = zoomImage(view, -15, box, 'before');
  expect(view.before).toBeCloseTo(0.5 * 2 ** (15 / 300), 10);
  expect(zoomImage(view, 15, box).before).toBe('fit');
  view = zoomImage(view, -285, box);
  expect(view.before).toBeCloseTo(1, 10);
  const smaller = zoomImage(view, 'zoomOut', box);
  expect(smaller.before).toBe(0.75);
  expect(zoomImage(smaller, 'zoomOut', box).before).toBe('fit');
  expect(zoomImage(view, 'resetZoom', box)).toMatchObject({
    active: 'before',
    before: 'fit',
    after: 0.75,
  });

  const fitted = zoomImage(view, 'resetZoom', box, 'after');
  expect(fitted).toMatchObject({ active: 'after', before: view.before, after: 'fit' });
  expect(fitted.pulse.before).toBe(view.pulse.before);
  expect(fitted.pulse.after).not.toBe(view.pulse.after);
});

test('Pixel wheel zoom stops at Fit, 16× or 32768 pixels on the longest edge', () => {
  const box = { fit: 0.5, longest: 1024 };
  const view = initialImageView({ after: 'added' });
  const large = zoomImage(view, -3000, box);
  expect(large.after).toBe(16);
  expect(zoomImage(large, 3000, box).after).toBe('fit');
  expect(zoomImage(view, -3000, { ...box, longest: 5000 }).after).toBe(6.5536);
});

test('The first key after a wheel gesture moves past the current zoom level', () => {
  let scale: Scale = 0.25;
  for (let i = 0; i < 30; i++) scale = imageScale(-10, scale, 0.125, 4096);
  expect(scale).toBeCloseTo(0.5, 10);
  expect(imageScale('zoomOut', scale, 0.125, 4096)).toBe(0.25);
  expect(imageScale('zoomIn', scale, 0.125, 4096)).toBe(0.75);
});

test('Zoom keys accept Command with plus, equals, minus or zero and leave typing alone', () => {
  const key = (value: string, extra?: Partial<KeyboardEvent>) =>
    zoomShortcut({
      key: value,
      code: '',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      defaultPrevented: false,
      isComposing: false,
      ...extra,
    });
  expect(key('=')).toBe('zoomIn');
  expect(key('+', { shiftKey: true })).toBe('zoomIn');
  expect(key('-', { code: 'NumpadSubtract' })).toBe('zoomOut');
  expect(key('0')).toBe('resetZoom');
  expect(key('0', { metaKey: false })).toBeUndefined();
  expect(key('-', { altKey: true })).toBeUndefined();
  expect(key('=', { isComposing: true })).toBeUndefined();
  expect(key('=', { defaultPrevented: true })).toBeUndefined();
});

function snapshot(changes: string, staged: string): Status {
  const list = (text: string) => Array.from(text, path => ({ path, code: 'M' }));
  return {
    branch: 'main',
    head: 'abc',
    ahead: 0,
    behind: 0,
    changes: list(changes),
    staged: list(staged),
  };
}
test('A failed commit clears when a new HEAD on the same branch leaves an empty index', () => {
  const before = snapshot('', 'A');
  const failure = { kind: 'commit' as const, revision: rev(before) };
  const clean = snapshot('', '');
  const committed = { ...clean, head: 'def' };
  expect(recovered(failure, clean)).toBeFalse();
  expect(recovered(failure, { ...committed, branch: 'other' })).toBeFalse();
  expect(recovered(failure, { ...committed, staged: before.staged })).toBeFalse();
  expect(recovered(failure, committed)).toBeTrue();
  expect(recovered({ kind: 'review' }, committed)).toBeFalse();
});
test('A clean working tree only resolves a failed push once the same upstream is in sync', () => {
  const synced = { ...snapshot('', ''), upstream: 'origin/main' };
  const failure = { kind: 'push' as const, revision: rev(synced) };
  expect(recovered(failure, undefined)).toBeFalse();
  expect(recovered(failure, { ...synced, ahead: 1 })).toBeFalse();
  expect(recovered(failure, { ...synced, behind: 1 })).toBeFalse();
  expect(recovered(failure, { ...synced, upstream: 'other/main' })).toBeFalse();
  expect(recovered(failure, { ...synced, branch: 'other' })).toBeFalse();
  expect(recovered(failure, { ...synced, head: 'amended', ahead: 1 })).toBeFalse();
  expect(recovered(failure, { ...rev(synced), staged: [], changes: [] })).toBeFalse();
  expect(recovered(failure, { ...synced, head: 'amended' })).toBeTrue();
  expect(recovered(failure, synced)).toBeTrue();
  expect(recovered({ kind: 'review' }, synced)).toBeFalse();
  expect(recovered({ kind: 'fetch', revision: rev(synced) }, synced)).toBeFalse();
});
test('A failed Pull or Undo clears once the terminal moved HEAD past it', () => {
  const before = { ...snapshot('', ''), upstream: 'origin/main', behind: 1 };
  const pull = { kind: 'pull' as const, revision: rev(before) };
  expect(recovered(pull, { ...before, behind: 0 })).toBeFalse();
  expect(recovered(pull, { ...before, head: 'merged', behind: 1 })).toBeFalse();
  expect(recovered(pull, { ...before, head: 'merged', behind: 0 })).toBeTrue();
  const undo = { kind: 'undo' as const, revision: rev(before) };
  expect(recovered(undo, before)).toBeFalse();
  expect(recovered(undo, { ...before, head: 'parent' })).toBeTrue();
});
test('A file edit replaces problems of other file edits, and only those', () => {
  const revision = rev(snapshot('A', ''));
  const stage = { kind: 'files' as const, revision };
  expect(replaces(stage, { kind: 'region', revision })).toBeTrue();
  expect(replaces(stage, { kind: 'discardTracked', revision })).toBeTrue();
  expect(replaces(stage, { kind: 'save', revision })).toBeTrue();
  expect(recovered({ kind: 'save', revision }, snapshot('', ''))).toBeFalse();
  expect(replaces(stage, { kind: 'commit', revision })).toBeFalse();
  expect(replaces(stage, { kind: 'push', revision })).toBeFalse();
  expect(replaces({ kind: 'push', revision }, { kind: 'push', revision })).toBeTrue();
});
test.each(['changes', 'staged'])(
  'Moving files in %s selects next, then previous, then closes',
  side => {
    const other = side === 'changes' ? 'staged' : 'changes';
    let s = side === 'changes' ? snapshot('ABCDE', '') : snapshot('', 'ABCDE');
    let sel: Selection | null = { root: '/project', side, path: 'C' };
    for (const path of ['D', 'E', 'B', 'A', null]) {
      const selectedPath = sel?.path;
      const file = s[side].find(f => f.path === selectedPath)!;
      const next = { ...s, [side]: s[side].filter(f => f !== file), [other]: [...s[other], file] };
      sel = afterEdit(sel!, [file], s, next);
      expect(sel).toEqual(path ? { root: '/project', side, path } : null);
      s = next;
    }
  }
);
test('Partial edits and sibling actions keep the selection, moving a whole section closes it', () => {
  const selection: Selection = { root: '/repo', side: 'changes', path: 'A' };
  const staged: Selection = { ...selection, side: 'staged' };
  const s = snapshot('AB', '');
  const mm = snapshot('AB', 'A');
  const ready = snapshot('', 'AB');
  expect(afterEdit(selection, [s.changes[0]!], s, mm)).toEqual(selection);
  expect(afterEdit(staged, [ready.staged[0]!], ready, snapshot('A', 'AB'))).toEqual(staged);
  expect(afterEdit(selection, [s.changes[1]!], s, snapshot('A', 'B'))).toEqual(selection);
  expect(afterEdit(selection, s.changes, s, ready)).toBeNull();
  expect(afterEdit(staged, ready.staged, ready, s)).toBeNull();
});
test('Stage in tree view follows the next displayed file, including untracked files', () => {
  const root = { path: 'README.md', code: '?' };
  const first = { path: 'src/lib/a.ts', code: '?' };
  const next = { path: 'src/lib/b.ts', code: '?' };
  const before = { ...snapshot('', ''), changes: [first, root, next] };
  const after = { ...before, changes: [root, next], staged: [first] };
  const selection: Selection = { root: '/repo', side: 'changes', path: first.path };
  expect(changeTree(before.changes).order).toEqual([first, next, root]);
  expect(afterEdit(selection, [first], before, after)).toEqual({ ...selection, path: root.path });
  expect(afterEdit(selection, [first], before, after, { tree: true })).toEqual({
    ...selection,
    path: next.path,
  });
});
test('Moving a folder from its second file selects the first sibling after the folder', () => {
  const a = { path: 'src/a', code: 'M' };
  const b = { path: 'src/b', code: 'M' };
  const next = { path: 'LICENSE', code: 'M' };
  const last = { path: 'README', code: 'M' };
  const before = { ...snapshot('', ''), changes: [last, a, b, next] };
  const after = { ...before, changes: [last, next], staged: [a, b] };
  const selection: Selection = { root: '/repo', side: 'changes', path: b.path };
  expect(afterEdit(selection, [a, b], before, after, { tree: true })).toEqual({
    ...selection,
    path: next.path,
  });
  const edit = fileEdit({
    kind: 'files',
    root: selection.root,
    side: selection.side,
    revision: rev(before),
    files: [a, b],
  })!;
  expect(afterEdit(edit.first, edit.files, before, after, { tree: true })).toEqual({
    ...selection,
    path: next.path,
  });
});
test('When all old neighbours vanish, advancing uses the first new file in the same section', () => {
  const before = snapshot('ABC', '');
  const after = snapshot('ZY', 'B');
  const selection: Selection = { root: '/repo', side: 'changes', path: 'B' };
  expect(afterEdit(selection, before.changes, before, after)).toEqual({ ...selection, path: 'Z' });
  expect(afterEdit(selection, before.changes, before, after, { tree: true })).toEqual({
    ...selection,
    path: 'Y',
  });
});
test('Follow an explicit rename only in the open section, never a copy or a move to staged', () => {
  const selection: Selection = { root: '/repo', side: 'changes', path: 'before' };
  const renamed = { code: 'R', oldPath: selection.path, path: 'after' };
  const status = snapshot('', '');
  expect(renamedSelection({ ...status, changes: [renamed] }, selection)).toEqual({
    ...selection,
    path: 'after',
  });
  expect(renamedSelection({ ...status, staged: [renamed] }, selection)).toBeNull();
  expect(
    renamedSelection({ ...status, changes: [{ ...renamed, code: 'C' }] }, selection)
  ).toBeNull();
});

test('Discard advances only the affected unstaged selection, including tracked batches', () => {
  const root = '/repo';
  const before = snapshot('ABC', 'AB');
  const revision = rev(before);
  const selection: Selection = { root, side: 'changes', path: 'A' };
  const target = { root, side: selection.side, file: before.changes[0]! };
  const single = { kind: 'discard' as const, target, revision };
  const batch = {
    kind: 'discardTracked' as const,
    root,
    revision,
    files: before.changes.slice(0, 2),
  };
  const files = fileEdit(single)!.files;
  expect(afterEdit(selection, files, before, snapshot('BC', 'AB'))?.path).toBe('B');
  const tracked = fileEdit(batch)!;
  expect(afterEdit(selection, tracked.files, before, snapshot('C', 'AB'))?.path).toBe('C');
  expect(covers(tracked, { ...selection, path: 'B' })).toBeTrue();
  expect(covers(tracked, { ...selection, path: 'C' })).toBeFalse();
  expect(covers(tracked, { ...selection, side: 'staged' })).toBeFalse();
  expect(covers(tracked, { ...selection, root: '/elsewhere' })).toBeFalse();
  expect(covers(fileEdit({ kind: 'push', root, revision }), selection)).toBeFalse();
});
test('A compact folder selects its entire subtree and excludes similarly named siblings', () => {
  const view = { path: 'src/ui/views/App.tsx', code: 'M' };
  const child = { path: 'src/ui/views/pages/Home.tsx', code: '?' };
  const other = { path: 'src-old/ui/views/App.tsx', code: 'D' };
  const tree = changeTree([view, other, child]);
  const folder = tree.nodes.find(entry => entry.path === 'src/ui/views');
  expect(folder).toMatchObject({ files: [child, view] });
});
test('A closed parent stays folded when removing a sibling makes its path compact', () => {
  const view = { path: 'src/ui/views/App.tsx', code: 'M' };
  const sibling = { path: 'src/ui/new.ts', code: '?' };
  const closed = (path: string) => path === 'src/ui';
  expect(changeTree([view, sibling], closed).nodes[0]?.path).toBe('src/ui');
  expect(changeTree([view], closed).nodes[0]?.path).toBe('src/ui');
  expect(changeTree([view]).nodes[0]?.path).toBe('src/ui/views');
});
test('Folding affects only matching repos and sections', () => {
  expect(layout('all', snapshot('', '')).open).toBeFalse();
  expect(layout('all', snapshot('', 'B')).open).toBeTrue();
  expect(layout('all', snapshot('A', 'B'))).toEqual({ open: true, staged: true, changes: true });
  expect(layout('unstaged', snapshot('', 'B')).open).toBeFalse();
  expect(layout('unstaged', snapshot('A', 'B'))).toEqual({
    open: true,
    staged: false,
    changes: true,
  });
  expect(layout('none', snapshot('A', 'B')).open).toBeFalse();
});

test('Single-line labels mark each mandatory break once and distinguish tabs from spaces', () => {
  expect(singleLineLabel('LF\nVT\vFF\fCR\rNEL\u0085LS\u2028PS\u2029CRLF\r\n\t end')).toBe(
    'LF↵VT↵FF↵CR↵NEL↵LS↵PS↵CRLF↵⇥ end'
  );
});

test('Single-line labels expose bidi controls and preserve RTL text, emoji and spacing', () => {
  expect(singleLineLabel('  عربي\u061C 👩‍💻\u00A0\u202EABC\u202C.ts  ')).toBe(
    '  عربي⟨U+061C⟩ 👩‍💻\u00A0⟨U+202E⟩ABC⟨U+202C⟩.ts  '
  );
});

test('Root-level repositories have a group distinct from the flat list', () => {
  expect(parent('/project')).toBe('/');
  expect(parent('/work/project')).toBe('/work');
  expect(parent('notes')).toBe('');
});

test('Only duplicate repository names need a distinguishing parent path', () => {
  const repos = ['/one/web/app', '/two/web/app', '/mobile/app', '/mobile/unique'];
  expect(Object.fromEntries(parentLabels(repos))).toEqual({
    '/one/web/app': 'one/web',
    '/two/web/app': 'two/web',
    '/mobile/app': 'mobile',
  });
});

test('Parent paths stay distinct when one is the suffix of another', () => {
  const repos = ['/app', '/work/app', '/me/work/app/', '/Users/me/work/app', '/work/app/app'];
  expect(Object.fromEntries(parentLabels(repos))).toEqual({
    '/app': '/',
    '/work/app': '/work',
    '/me/work/app/': '/me/work',
    '/Users/me/work/app': 'Users/me/work',
    '/work/app/app': 'app',
  });
});

test('Save targets unstaged changes and Cancel returns to the surviving side', () => {
  const root = '/repo';
  const before = snapshot('AB', 'A');
  const revision = rev(before);
  const saveAction = {
    kind: 'save' as const,
    target: { root, side: 'changes' as const, file: before.changes[0]! },
    revision,
    original: 'a\n',
    text: 'b\n',
  };
  const edit = fileEdit(saveAction)!;
  expect(edit.first).toEqual({ root, side: 'changes', path: 'A' });
  expect(afterEdit(edit.first, edit.files, before, snapshot('AB', 'A'))).toEqual({
    root,
    side: 'changes',
    path: 'A',
  });
  expect(afterEdit(edit.first, edit.files, before, snapshot('B', 'A'))).toEqual({
    root,
    side: 'changes',
    path: 'B',
  });
  expect(afterEdit(edit.first, edit.files, before, snapshot('', 'A'))).toBeNull();

  const sel: Selection = { root, side: 'changes', path: 'A' };
  expect(survivingSide(snapshot('A', 'A'), sel)).toEqual(sel);
  expect(survivingSide(snapshot('', 'A'), sel)).toEqual({ root, side: 'staged', path: 'A' });
  expect(survivingSide(snapshot('', ''), sel)).toBeNull();
  expect(survivingSide(undefined, sel)).toBeNull();
});

test('Editor source and scroll anchor map unstaged, staged-only and staged+unstaged', () => {
  const stagedRaw =
    'diff --git a/f.ts b/f.ts\n--- a/f.ts\n+++ b/f.ts\n@@ -1,5 +1,4 @@\n a\n-b1\n-b2\n+b\n c\n d\n';
  const unstagedRaw =
    'diff --git a/f.ts b/f.ts\n--- a/f.ts\n+++ b/f.ts\n@@ -1,4 +1,4 @@\n a\n b\n-c\n+C\n d\n';
  const stagedPatch = { raw: stagedRaw, partial: true, edit: {}, version: 1 };
  const unstagedPatch = { raw: unstagedRaw, partial: true, edit: {}, version: 2 };

  const unstagedSrc = editorSource('f.ts', unstagedPatch, true);
  expect(unstagedSrc.item.type).toBe('diff');
  expect(unstagedSrc.text).toBe('a\nb\nC\nd\n');

  const stagedSrc = editorSource('f.ts', stagedPatch, false);
  expect(stagedSrc.item.type).toBe('file');
  expect(stagedSrc.text).toBe('a\nb\nc\nd\n');
  expect(
    editorSource(
      'empty.txt',
      { raw: '', partial: false, empty: 'after', edit: {}, version: 3 },
      true
    )
  ).toEqual({
    text: '',
    bom: '',
    body: '',
    key: 'file\0',
    item: {
      id: editorItemId,
      edit: true,
      version: 3,
      type: 'file',
      file: { name: 'empty.txt', contents: '' },
    },
  });

  // Unstaged diff -> keeps exact side and line.
  const unstagedDiff = unstagedSrc.item.type === 'diff' ? unstagedSrc.item.fileDiff : undefined;
  expect(
    editorAnchor(
      { type: 'line', id: 'x', side: 'additions', lineNumber: 3, viewportOffset: 12 },
      unstagedDiff!,
      'changes',
      unstagedSrc
    )
  ).toEqual({
    type: 'line',
    id: editorItemId,
    side: 'additions',
    lineNumber: 3,
    viewportOffset: 12,
  });

  // Staged-only diff -> maps deletion line after deleted block to plain file line.
  const stagedDiff = editorSource('f.ts', stagedPatch, true);
  const stagedMeta = stagedDiff.item.type === 'diff' ? stagedDiff.item.fileDiff : undefined;
  expect(
    editorAnchor(
      { type: 'line', id: 'x', side: 'deletions', lineNumber: 5, viewportOffset: 7 },
      stagedMeta!,
      'staged',
      stagedSrc
    )
  ).toEqual({
    type: 'line',
    id: editorItemId,
    side: undefined,
    lineNumber: 4,
    viewportOffset: 7,
  });

  // Staged with unstaged changes -> maps staged new-side line to unstaged deletions (old) side.
  expect(
    editorAnchor(
      { type: 'line', id: 'x', side: 'additions', lineNumber: 3, viewportOffset: 9 },
      stagedMeta!,
      'staged',
      unstagedSrc
    )
  ).toEqual({
    type: 'line',
    id: editorItemId,
    side: 'deletions',
    lineNumber: 3,
    viewportOffset: 9,
  });

  // Pure deletion of entire file on staged -> clamps to line 1, never line 0.
  const clearedRaw = 'diff --git a/f.ts b/f.ts\n--- a/f.ts\n+++ b/f.ts\n@@ -1,2 +0,0 @@\n-a\n-b\n';
  const clearedSrc = editorSource(
    'f.ts',
    { raw: clearedRaw, partial: true, edit: {}, version: 4 },
    false
  );
  const clearedMeta = editorSource(
    'f.ts',
    { raw: clearedRaw, partial: true, edit: {}, version: 5 },
    true
  );
  expect(clearedMeta.item.type).toBe('diff');
  if (clearedMeta.item.type !== 'diff') throw new Error('Expected diff item');
  expect(
    editorAnchor(
      { type: 'line', id: 'x', side: 'deletions', lineNumber: 2, viewportOffset: 0 },
      clearedMeta.item.fileDiff,
      'staged',
      clearedSrc
    )
  ).toEqual({
    type: 'line',
    id: editorItemId,
    side: undefined,
    lineNumber: 1,
    viewportOffset: 0,
  });
});
