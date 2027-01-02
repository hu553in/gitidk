import { afterEach, beforeEach, expect, setDefaultTimeout, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  truncate,
  unlink,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { discard } from '../src/discard';
import {
  branchChoices,
  branches,
  commitHash,
  edit,
  git,
  patch,
  push,
  reviewPush,
  status,
} from '../src/git';
import { details, history, historyPage } from '../src/history';
import { readMarkdownImages } from '../src/images';
import { externalURL } from '../src/media';
import type { Confirm, Side, Status } from '../src/model';
import { editableText } from '../src/patch';
import { locateRegions, parseSingleFileDiff } from '../src/regions';
import { literalPath } from '../src/repository';
import { lastCommit } from '../src/rewrite';
import { save as saveFile } from '../src/save';
import { diffItem, markdownDocuments, svgImages } from '../src/ui/diffView';
import { rev } from '../src/ui/state';

setDefaultTimeout(30_000);

let root: string;
let temp: string;
const command = (...args: string[]) => git(root, args);
const regions = (raw: string) =>
  locateRegions(parseSingleFileDiff(raw, true)!).map(({ region }) => region);
const write = (name: string, data: string | Uint8Array) => Bun.write(join(root, name), data);
const move = (s: Status, side: Side, files = s[side]) =>
  edit({ kind: 'files', root, side, revision: s, files });
const commit = (s: Status, message = 'Prepare\n\nNotes') =>
  edit({ kind: 'commit', root, revision: s, message, files: s.staged });

beforeEach(async () => {
  temp = await realpath(await mkdtemp(join(tmpdir(), 'gitidk-git-')));
  root = join(temp, 'work');
  await git(temp, ['init', '-q', '-b', 'main', root]);
});
afterEach(async () => {
  await rm(temp, { recursive: true, force: true });
});

test("Commit hash follows HEAD and respects the repository's abbreviation length", async () => {
  await expect(commitHash(root, true)).rejects.toThrow();
  await command('commit', '--allow-empty', '-m', 'First');
  await command('config', 'core.abbrev', '12');
  const { head } = await status(root);
  expect(await commitHash(root, false)).toBe(head);
  expect(await commitHash(root, true)).toBe(head.slice(0, 12));
});

test('A literal path stays a single file across the first stage, reset and rename', async () => {
  const name = ':(glob) [a]\n*.ts ';
  await write(name, 'source\n');
  await write('a.ts', 'other');
  const s = await status(root);
  const file = s.changes.find(f => f.path === name)!;
  await patch({ root, side: 'changes', file });
  expect(await command('ls-files')).toBe('');
  await move(s, 'changes', [file]);
  expect(await command('ls-files', '-z')).toBe(name + '\0');
  await move(await status(root), 'staged');
  expect(await command('ls-files')).toBe('');
  await move(await status(root), 'changes');
  await commit(await status(root));
  await command('mv', '--', name, 'new.ts');
  await write(name, 'independent\n');
  const renamed = await status(root);
  await expect(move(renamed, 'staged')).rejects.toThrow('occupied');
  await unlink(join(root, name));
  await move(await status(root), 'staged');
  expect(await command('show', ':' + name)).toBe('source\n');
  expect(await command('ls-files', 'new.ts')).toBe('');
});

test('Unstaging a case-only rename restores the index and keeps the file', async () => {
  await write('readme.md', 'base');
  await command('add', 'readme.md');
  await command('commit', '-qm', 'base');
  await command('mv', 'readme.md', 'README.md');
  await move(await status(root), 'staged');
  expect(await command('ls-files')).toBe('readme.md\n');
  expect(await Bun.file(join(root, 'README.md')).text()).toBe('base');
});

test('Editing a middle block with offsets preserves CRLF, EOF and unrelated working edits', async () => {
  const name = 'пакет\u2028 [ab].ts';
  const base = Array.from({ length: 25 }, (_, i) => 'line ' + i).join('\r\n');
  await write(name, base);
  await move(await status(root), 'changes');
  await commit(await status(root));
  const update = base
    .replace('line 0', 'new\r\nline 0')
    .replace('line 7', 'middle')
    .replace('line 24', 'last');
  await write(name, update);
  async function middle(side: Side) {
    const revision = await status(root);
    const target = { root, side, file: revision[side][0]! };
    const p = await patch(target);
    expect(p.partial).toBeTrue();
    const blocks = regions(p.raw);
    expect(blocks).toHaveLength(3);
    return { kind: 'region' as const, revision, target, region: blocks[1]!, raw: p.raw };
  }
  const original = await middle('changes');
  await edit(original);
  expect(await command('show', ':' + name)).toBe(base.replace('line 7', 'middle'));
  await expect(edit(original)).rejects.toThrow('stale');
  await move(await status(root), 'changes');
  await write(name, update + '!');
  await edit(await middle('staged'));
  expect(await command('show', ':' + name)).toBe(update.replace('middle', 'line 7'));
  expect(await Bun.file(join(root, name)).text()).toBe(update + '!');
});

const png = await Bun.file(join(import.meta.dir, '../icon.iconset/icon_16x16.png')).bytes();
const imageURL = (data: Uint8Array, format = 'png') =>
  'data:image/' + format + ';base64,' + Buffer.from(data).toString('base64');

test('Image diffs keep HEAD, index and working bytes separate across both sides and a rename', async () => {
  const path = 'art [1].PNG';
  const staged = await new Bun.Image(png).rotate(90).png().bytes();
  const edited = await new Bun.Image(png).flip().png().bytes();
  const preview = async (side: Side) =>
    await patch({ root, side, file: (await status(root))[side][0]! });
  await write(path, png);
  expect((await preview('changes')).images).toEqual({ after: imageURL(png) });
  await command('add', '-N', path);
  expect((await preview('changes')).images).toEqual({ after: imageURL(png) });
  await command('add', path);
  await write(path, edited);
  expect((await preview('staged')).images).toEqual({ after: imageURL(png) });
  await command('commit', '-qm', 'base');
  await write(path, png);
  await chmod(join(root, path), 0o755);
  expect((await preview('changes')).note).toBe('File mode changed.');
  await chmod(join(root, path), 0o644);
  await write(path, staged);
  await command('add', path);
  await write(path, edited);
  expect((await preview('staged')).images).toEqual({
    before: imageURL(png),
    after: imageURL(staged),
  });
  expect((await preview('changes')).images).toEqual({
    before: imageURL(staged),
    after: imageURL(edited),
  });
  await unlink(join(root, path));
  expect((await preview('changes')).images).toEqual({ before: imageURL(staged) });
  await command('add', path);
  expect((await preview('staged')).images).toEqual({ before: imageURL(png) });
  await write('new.png', png);
  await command('add', 'new.png');
  const rename = await preview('staged');
  expect(rename.images).toEqual({ before: imageURL(png), after: imageURL(png) });
  expect(rename.note).toBe('File renamed without content changes.');
});

test('JPEG, WebP and AVIF keep the original bytes and corrupt files fall back to binary', async () => {
  const preview = (path: string) => patch({ root, side: 'changes', file: { path, code: '?' } });
  for (const format of ['jpeg', 'webp', 'avif'] as const) {
    const data = await new Bun.Image(png)[format]().bytes();
    const path = 'preview.' + format;
    await write(path, data);
    expect((await preview(path)).images).toEqual({ after: imageURL(data, format) });
  }
  await write('a.svg', '<svg></svg>');
  expect((await preview('a.svg')).raw).toContain('+<svg>');
  await write('a.png', 'version https://git-lfs.github.com/spec/v1\n');
  expect((await preview('a.png')).raw).toContain('+version ');
  await write('a.png', png.subarray(0, 40));
  expect((await preview('a.png')).note).toBe('Binary file.');
});

test('HEIC and HEIF are excluded by extension and by detected format', async () => {
  const heic = await new Bun.Image(png).heic().buffer();
  const heif = Buffer.from(heic);
  heif.write('mif1', 8);
  for (const [path, data] of [
    ['photo.HEIC', png],
    ['photo.heif', png],
    ['photo.jpg', heic],
    ['photo.avif', heif],
  ] as const) {
    await write(path, data);
    const result = await patch({ root, side: 'changes', file: { path, code: '?' } });
    expect(result).toEqual({ raw: '', partial: false, note: 'Binary file.' });
  }
});

test('GIFs keep both frames within the byte and logical screen limits', async () => {
  const preview = (path: string) => patch({ root, side: 'changes', file: { path, code: '?' } });
  const gif = Buffer.from(
    'R0lGODlhDAAMAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQADAAAACwAAAAADAAMAAACCoSPqcvtD6OclBUAIfkEAAwAAAAsAAAAAAwADACAAAD/AAAAAgqEj6nL7Q+jnJQVADs=',
    'base64'
  );
  await write('animation.gif', gif);
  expect((await preview('animation.gif')).images).toEqual({ after: imageURL(gif, 'gif') });
  const largeCanvas = Buffer.from(gif);
  largeCanvas.writeUInt16LE(2000, 6);
  largeCanvas.writeUInt16LE(1001, 8);
  await write('animation.gif', largeCanvas);
  expect((await preview('animation.gif')).note).toContain('GIF too large');
  const hugeGif = Buffer.from(gif);
  const firstFrameSize = gif.indexOf(0x2c) + 5;
  for (const offset of [6, firstFrameSize]) {
    hugeGif.writeUInt16LE(16_384, offset);
    hugeGif.writeUInt16LE(16_384, offset + 2);
  }
  await write('renamed.png', hugeGif);
  expect((await preview('renamed.png')).note).toContain('GIF too large');
  await write('animation.gif', Buffer.concat([gif, Buffer.alloc(2 * 1024 * 1024)]));
  expect((await preview('animation.gif')).note).toContain('GIF too large');
  await command('add', 'animation.gif');
  const file = (await status(root)).staged[0]!;
  expect((await patch({ root, file, side: 'staged' })).note).toContain('GIF too large');
});

test('An original at both limits can appear on either side of the diff', async () => {
  const path = 'photo.jpg';
  const photo = Buffer.alloc(3 * 1024 * 1024);
  photo.set(await new Bun.Image(png).resize(3000, 3000).jpeg().bytes());
  await write(path, photo);
  const original = imageURL(photo, 'jpeg');
  const untracked = await patch({ root, side: 'changes', file: { path, code: '?' } });
  expect(untracked.images).toEqual({ after: original });
  await command('add', path);
  const index = await command('rev-parse', ':' + path);
  await write(path, png);
  const current = await status(root);
  const staged = await patch({ root, side: 'staged', file: current.staged[0]! });
  const working = await patch({ root, side: 'changes', file: current.changes[0]! });
  expect(staged.images).toEqual({ after: original });
  expect(working.images).toEqual({ before: original, after: imageURL(png) });
  expect(await command('rev-parse', ':' + path)).toBe(index);
  expect(await Bun.file(join(root, path)).bytes()).toEqual(png);
});

test("Markdown previews follow Git's full diff on each side, including collapsed context", async () => {
  const path = 'Notes.MARKDOWN';
  const docs = async (side: Side) => {
    const data = await patch({ root, side, file: (await status(root))[side][0]! });
    return markdownDocuments(path, data, diffItem(data, true)?.fileDiff);
  };
  const shared = 'unchanged paragraph\n\n'.repeat(12);
  await write(path, '# Original\n' + shared);
  expect(await docs('changes')).toEqual({ after: '# Original\n' + shared });
  await command('add', path);
  await command('commit', '-qm', 'base');
  await write(path, '# Staged\n' + shared);
  await command('add', path);
  await command('config', 'filter.notes.clean', 'sed s/local/filtered/g');
  await write('.git/info/attributes', '*.MARKDOWN filter=notes\n');
  await write(path, '# local\n' + shared);
  expect(await docs('staged')).toEqual({
    before: '# Original\n' + shared,
    after: '# Staged\n' + shared,
  });
  expect(await docs('changes')).toEqual({
    before: '# Staged\n' + shared,
    after: '# filtered\n' + shared,
  });
  await unlink(join(root, path));
  expect(await docs('changes')).toEqual({ before: '# Staged\n' + shared });
});

test('Markdown limits count lone carriage returns as line endings and file bytes', async () => {
  const path = 'Notes.md';
  const preview = async (text: string) => {
    await write(path, text);
    const data = await patch({ root, side: 'changes', file: { path, code: '?' } });
    return markdownDocuments(path, data, diffItem(data, false)?.fileDiff);
  };
  const lines = 'one\rtwo\r\n'.repeat(2500);
  expect(await preview(lines)).toEqual({ after: lines });
  expect(await preview(lines + 'extra')).toBeUndefined();
  const full = 'x'.repeat(256 * 1024 - 1) + '\r';
  expect(await preview(full)).toEqual({ after: full });
  expect(await preview('x' + full)).toBeUndefined();
});

test('An empty Markdown document is distinct from an absent side', async () => {
  const path = 'Blank.md';
  const docs = async () => {
    const data = await patch({ root, side: 'changes', file: (await status(root)).changes[0]! });
    return markdownDocuments(path, data, diffItem(data, true)?.fileDiff);
  };
  await write(path, '');
  expect(await docs()).toEqual({ after: '' });
  await command('add', path);
  await write(path, 'New text');
  expect(await docs()).toEqual({ before: '', after: 'New text' });
  await unlink(join(root, path));
  expect(await docs()).toEqual({ before: '' });
});

test('Only web and email links can open outside the Markdown preview', () => {
  expect(externalURL('HTTPS://Example.org/a%20b#c')).toBe('https://example.org/a%20b#c');
  expect(externalURL('http://example.org')).toBe('http://example.org/');
  expect(externalURL('https://Ubuntu.com/a')).toBe('https://ubuntu.com/a');
  expect(externalURL('mailto:user@example.org?subject=Docs')).toBe(
    'mailto:user@example.org?subject=Docs'
  );
  for (const address of [
    '#part',
    'a.md',
    'file:///tmp/a',
    'javascript:alert(1)',
    'tel:123',
    'https://',
    'https://example.org/a\nb',
    'mailto:',
    'mailto://example.org',
  ])
    expect(externalURL(address)).toBeUndefined();
});

test("Markdown images follow each document's path and revision, including unchanged assets", async () => {
  const references = [
    '../art/a%20b.png?v=2#logo',
    'missing.png',
    '../../link.svg',
    '../../shared.svg',
  ];
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
  const staged = await new Bun.Image(png).rotate(90).png().bytes();
  const edited = await new Bun.Image(png).flip().png().bytes();
  await write('shared.svg', svg);
  await symlink('shared.svg', join(root, 'link.svg'));
  await write('old/art/a b.png', png);
  await command('add', '.');
  await command('commit', '-qm', 'base');
  await write('new/art/a b.png', staged);
  await command('add', '.');
  await write('new/art/a b.png', edited);
  for (const [source, path, data] of [
    ['HEAD', 'old/docs/readme.md', png],
    ['index', 'new/docs/readme.md', staged],
    ['working', 'new/docs/readme.md', edited],
  ] as const) {
    expect(await readMarkdownImages({ root, source, path, references })).toEqual([
      imageURL(data),
      null,
      null,
      imageURL(svg, 'svg+xml'),
    ]);
  }
});

test('A blocked or oversized Markdown image leaves the other images available', async () => {
  await write('art/logo.png', png);
  await write('../outside.png', png);
  await write('photo.heic', png);
  const corrupt = Buffer.alloc(3 * 1024 * 1024);
  await write('invalid.svg', corrupt);
  await write('invalid-utf8.svg', Buffer.from([0xff]));
  await write('corrupt.png', corrupt);
  await write('oversized.jpg', await new Bun.Image(png).resize(3001, 3000).jpeg().bytes());
  await write('.git/private.png', png);
  await symlink('art', join(root, 'dir'));
  await symlink('art/logo.png', join(root, 'link.png'));
  const big = Buffer.alloc(3 * 1024 * 1024 + 1);
  big.set(png);
  await write('big.png', big);
  const blocked = [
    '../%2e%2e/outside.png',
    '/../art/logo.png',
    '%2F../art/logo.png',
    '../.git/private.png',
    '../dir/logo.png',
    '../link.png',
    '../bad%2.png',
    '../photo.heic',
    '../invalid.svg',
    '../invalid-utf8.svg',
    '../corrupt.png',
    '../oversized.jpg',
    '../big.png',
  ];
  const references = [...blocked, '../art/logo.png'];
  const urls = await readMarkdownImages({ root, source: 'working', path: 'docs/a.md', references });
  expect(urls).toEqual([...blocked.map(() => null), imageURL(png)]);
});

test('A Markdown page caps the combined area of small but high-resolution images', async () => {
  const photo = await new Bun.Image(png).resize(3000, 3000).jpeg().bytes();
  const references = ['one.jpg', 'two.jpg', 'three.jpg'];
  for (const name of references) await write(name, photo);
  const urls = await readMarkdownImages({ root, source: 'working', path: 'README.md', references });
  expect(urls.map(Boolean)).toEqual([true, true, false]);
});

test('Oversized images leave only whole-file actions in both diffs', async () => {
  const path = 'large.jpg';
  const preview = (side: Side) => status(root).then(s => patch({ root, side, file: s[side][0]! }));
  const limited = {
    raw: '',
    partial: false,
    note: 'Image too large to preview. The limit is 3 MiB and 9 million pixels per image.',
  };
  await write(path, await new Bun.Image(png).resize(3001, 3000).jpeg().bytes());
  expect(await preview('changes')).toEqual(limited);
  const large = Buffer.alloc(3 * 1024 * 1024 + 1);
  large.set(png);
  await write(path, large);
  expect(await preview('changes')).toEqual(limited);
  await command('add', path);
  await write(path, png);
  expect(await preview('staged')).toEqual(limited);
  expect(await preview('changes')).toEqual(limited);
});

test('SVG previews use the full staged and working sides, even with collapsed context', async () => {
  const path = 'icon.SVG';
  const svg = (color: string) =>
    '<svg xmlns="http://www.w3.org/2000/svg">\n' +
    '<!-- π -->\n'.repeat(12) +
    `<path fill="${color}" d="M1 1L4 2L8 9Z"/>\n` +
    '<!-- end -->\n'.repeat(12) +
    '</svg>';
  const preview = async (side: Side) => {
    const data = await patch({ root, side, file: (await status(root))[side][0]! });
    const item = diffItem(data, true)!;
    const images = svgImages(path, data);
    const decode = (src?: string) => src && decodeURIComponent(src.split(',')[1]!);
    return [decode(images?.before), decode(images?.after), item.annotations?.length];
  };
  await write(path, svg('red'));
  expect(await preview('changes')).toEqual([undefined, svg('red'), 0]);
  await command('add', path);
  await command('commit', '-qm', 'base');
  await write(path, svg('currentColor'));
  await command('add', path);
  await write(path, svg('#fff'));
  expect(await preview('staged')).toEqual([svg('red'), svg('currentColor'), 1]);
  expect(await preview('changes')).toEqual([svg('currentColor'), svg('#fff'), 1]);
  const withCR = svg('blue') + '\r';
  await write(path, withCR);
  expect(await preview('changes')).toEqual([svg('currentColor'), withCR, 0]);
  await unlink(join(root, path));
  expect(await preview('changes')).toEqual([svg('currentColor'), undefined, 0]);
});

test('A broken index image cannot borrow the HEAD or working image on either side', async () => {
  await write('a.png', png);
  await command('add', 'a.png');
  await command('commit', '-qm', 'base');
  await write('a.png', png.subarray(0, 40));
  await command('add', 'a.png');
  await write('a.png', png);
  const current = await status(root);
  for (const side of ['staged', 'changes'] as const) {
    const p = await patch({ root, side, file: current[side][0]! });
    expect(p.images).toBeUndefined();
    expect(p.note).toBe('Binary file.');
  }
});

test('Image previews refuse paths outside the requested change and never follow links', async () => {
  const preview = (path: string) => patch({ root, side: 'changes', file: { path, code: '?' } });
  await Bun.write(join(temp, 'outside.png'), png);
  await symlink('../outside.png', join(root, 'link.png'));
  await symlink('..', join(root, 'parent'));
  expect((await preview('link.png')).note).toBe('Symbolic link.');
  await expect(preview('parent/outside.png')).rejects.toThrow();
  await expect(preview('../outside.png')).rejects.toThrow();
  await write('clean.png', png);
  await command('add', 'clean.png');
  await expect(preview('clean.png')).rejects.toThrow();
});

test('Only the compact diff fallback marks missing context, even for non-UTF-8 data', async () => {
  async function change(context: string, line: string) {
    await write('a', context + 'old\n');
    await command('add', 'a');
    await Bun.write(join(root, 'a'), Buffer.from(context + line + '\n', 'latin1'));
    return await patch({ root, side: 'changes', file: (await status(root)).changes[0]! });
  }
  const large = 'x'.repeat(5 * 1024 * 1024) + '\n1\n2\n3\n';
  const text = await change(large, 'new');
  expect(text.raw).toContain('-old\n+new\n');
  expect(text.compact).toBeTrue();
  const invalid = await change(large, '\u00FF');
  expect(invalid.note).toContain('Non-UTF-8');
  expect(invalid.compact).toBeTrue();
  const full = await change('', '\u00FF');
  expect(full.note).toBe(invalid.note);
  expect(full.compact).toBeFalsy();
});

async function firstRegion(base: string, update: string) {
  await write('a', base);
  await command('add', 'a');
  await write('a', update);
  const revision = await status(root);
  const target = { root, side: 'changes' as const, file: revision.changes[0]! };
  const { raw, partial } = await patch(target);
  expect(partial).toBeTrue();
  return { kind: 'region' as const, target, revision, raw, region: regions(raw)[0]! };
}

test('Folding and staging keep Git headers embedded in text', async () => {
  const base = 'paragraph\n'.repeat(12);
  const update =
    'example\rBinary files a/x and b/x differ\rnew file mode 120000\u2028@@ -1 +1 @@\n' + base;
  await edit(await firstRegion(base, update));
  expect(await command('show', ':a')).toBe(update);
});

test('Blank context stays editable with diff.suppressBlankEmpty', async () => {
  await command('config', 'diff.suppressBlankEmpty', 'true');
  await edit(await firstRegion('first\n\nold\n', 'first\n\nnew\n'));
  expect(await command('show', ':a')).toBe('first\n\nnew\n');
});

test('Partial staging honors whitespace errors and never rewrites the selected lines', async () => {
  const action = await firstRegion('old\n', 'new  \n');
  for (const mode of ['error', 'error-all', 'fix', 'strip']) {
    await command('config', 'apply.whitespace', mode);
    await expect(edit(action)).rejects.toThrow('whitespace');
    expect(await command('show', ':a')).toBe('old\n');
  }
  await command('config', 'apply.whitespace', 'warn');
  await edit(action);
  expect(await command('show', ':a')).toBe('new  \n');
});

test('Commit checks the staged blob, runs hooks and keeps later working edits', async () => {
  await write('a', 'first');
  await command('add', 'a');
  const reviewed = await status(root);
  await write('a', 'second');
  await command('add', 'a');
  await expect(commit(reviewed)).rejects.toThrow('Staged');
  await write('a', 'third');
  const s = await status(root);
  const hook = '.git/hooks/pre-commit';
  await write(hook, "#!/bin/sh\necho 'review required' >&2\nexit 1\n");
  await chmod(join(root, hook), 0o755);
  await expect(commit(s)).rejects.toThrow('review required');
  await unlink(join(root, hook));
  expect((await commit(s))?.warning).toBeUndefined();
  expect(await command('show', 'HEAD:a')).toBe('second');
  expect(await command('log', '-1', '--format=%B')).toContain('Prepare\n\nNotes');
  expect(await Bun.file(join(root, 'a')).text()).toBe('third');
  await move(await status(root), 'changes');
  await write(hook, "#!/bin/sh\necho 'hook' > b\ngit add b\n");
  await chmod(join(root, hook), 0o755);
  expect((await commit(await status(root)))?.warning).toContain('Review');
  expect(await command('show', 'HEAD:b')).toBe('hook\n');
});

test('Git hooks and required filters do not receive GIT_LITERAL_PATHSPECS and literal pathspecs stay exact', async () => {
  const remote = join(temp, 'origin.git');
  const ran = join(root, '.git/hooks.log');
  await git(temp, ['init', '--bare', '-q', '-b', 'main', remote]);
  await write('.gitattributes', '*.c filter=check\n');
  await write('header.h', 'int sample(void);\n');
  await write('sample.c', 'int main(void) {\n  return 0;\n}\n');
  await write('ignored.c', 'int ignored(void) { return 0; }\n');
  await command('config', 'filter.check.clean', 'git grep -q --untracked -I "" -- "*.h" && cat');
  await command('config', 'filter.check.required', 'true');
  const script = [
    '#!/bin/sh',
    'set -eu',
    'name=$(basename "$0")',
    'if [ -z "${GIT_LITERAL_PATHSPECS+x}" ] && [ "$(git grep --untracked -Il "" -- "*.c" ":!ignored.c")" = "sample.c" ]; then',
    '  printf \'%s:ok\\n\' "$name" >> .git/hooks.log',
    'else',
    '  printf \'%s:fail\\n\' "$name" >> .git/hooks.log',
    '  exit 1',
    'fi',
    '',
  ].join('\n');
  for (const name of [
    'pre-commit',
    'commit-msg',
    'pre-push',
    'post-checkout',
    'post-index-change',
  ]) {
    const hookPath = join(root, '.git/hooks', name);
    await Bun.write(hookPath, script);
    await chmod(hookPath, 0o755);
  }
  const previous = process.env['GIT_LITERAL_PATHSPECS'];
  process.env['GIT_LITERAL_PATHSPECS'] = '1';
  try {
    await move(await status(root), 'changes');
    expect((await commit(await status(root), 'Initial commit'))?.warning).toBeUndefined();
    expect(
      (
        await edit({
          kind: 'amend',
          root,
          revision: await status(root),
          message: 'Initial commit (amended)',
          published: false,
        })
      )?.warning
    ).toBeUndefined();
    await command('remote', 'add', 'origin', remote);
    await command('push', '-q', '--no-verify', '-u', 'origin', 'main');
    await write('sample.c', 'int main(void) {\n  return 1;\n}\n');
    const changed = await status(root);
    const sample = changed.changes.find(f => f.path === 'sample.c')!;
    const p = await patch({ root, side: 'changes', file: sample });
    const [region] = regions(p.raw);
    await edit({
      kind: 'region',
      target: { root, side: 'changes', file: sample },
      revision: changed,
      region: region!,
      raw: p.raw,
    });
    await move(await status(root), 'staged');
    await move(await status(root), 'changes');
    expect((await commit(await status(root), 'Second commit'))?.warning).toBeUndefined();
    await push(root, await status(root));
    await edit({
      kind: 'switch',
      root,
      revision: await status(root),
      branch: 'topic',
      create: true,
    });
    expect((await status(root)).branch).toBe('topic');
    const executed = (await Bun.file(ran).text()).trim().split('\n');
    expect(executed.every(entry => entry.endsWith(':ok'))).toBeTrue();
    for (const hookName of [
      'pre-commit',
      'commit-msg',
      'pre-push',
      'post-checkout',
      'post-index-change',
    ])
      expect(executed).toContain(hookName + ':ok');

    for (const sibling of ['a.ts', 'xb.ts', 'x.ts', 'y.ts']) await write(sibling, sibling + '\n');
    for (const literal of [':', ':(glob)*.ts', '*.ts', 'x?.ts', '[xy].ts']) {
      await write(literal, literal + '\n');
      const before = await status(root);
      const entry = before.changes.find(f => f.path === literal)!;
      expect((await patch({ root, side: 'changes', file: entry })).raw).toContain(literal);
      await move(before, 'changes', [entry]);
      expect((await status(root)).staged.map(f => f.path)).toEqual([literal]);
      const stagedEntry = (await status(root)).staged[0]!;
      expect((await patch({ root, side: 'staged', file: stagedEntry })).raw).toContain(literal);
      await move(await status(root), 'staged', [stagedEntry]);
      expect((await status(root)).staged).toEqual([]);
    }
  } finally {
    if (previous === undefined) delete process.env['GIT_LITERAL_PATHSPECS'];
    else process.env['GIT_LITERAL_PATHSPECS'] = previous;
  }
});

test('Push checks the exact branch and destination and never follows tags', async () => {
  const remote = join(temp, 'origin.git');
  await git(temp, ['init', '--bare', '-q', '-b', 'main', remote]);
  await write('a', 'base');
  await move(await status(root), 'changes');
  await commit(await status(root));
  await command('remote', 'add', 'origin', remote);
  await expect(push(root, await status(root))).rejects.toThrow('upstream');
  await command('push', '-q', '-u', 'origin', 'main');
  await write('a', 'next');
  await move(await status(root), 'changes');
  await commit(await status(root));
  const s = await status(root);
  await command('checkout', '-qb', 'new');
  await expect(push(root, s)).rejects.toThrow('revision');
  await command('checkout', '-q', 'main');
  await command('config', 'remote.origin.mirror', 'true');
  await expect(push(root, s)).rejects.toThrow('mirror');
  await command('config', '--unset', 'remote.origin.mirror');
  await command('config', 'push.followTags', 'true');
  await command('tag', '-a', 'v1', '-m', 'example');
  await command('branch', s.head, 'HEAD^');
  await push(root, s);
  expect((await git(remote, ['rev-parse', 'HEAD'])).trim()).toBe(s.head);
  expect(await git(remote, ['tag'])).toBe('');
});

test('Push and Pull refuse a different upstream, including a change in a post-commit hook', async () => {
  await command('commit', '--allow-empty', '-qm', 'base');
  for (const name of ['other', 'origin']) {
    const remote = join(temp, name);
    await git(temp, ['init', '--bare', '-q', '-b', 'main', remote]);
    await command('remote', 'add', name, remote);
    await command('push', '-qu', name, 'main');
  }
  const before = rev(await status(root));
  await command('branch', '--set-upstream-to=other/main');
  for (const kind of ['pull', 'push'] as const)
    await expect(edit({ kind, root, revision: before })).rejects.toThrow(/upstream/iu);
  await command('branch', '--set-upstream-to=origin/main');

  async function publish(message: string) {
    await write('a', message);
    await command('add', 'a');
    const s = await status(root);
    return await edit({
      kind: 'commit',
      root,
      revision: rev(s),
      files: s.staged,
      message,
      push: true,
    });
  }
  await command('config', 'remote.pushDefault', 'other');
  await expect(publish('blocked')).rejects.toThrow('remote.pushDefault');
  expect((await command('rev-parse', 'HEAD')).trim()).toBe(before.head);
  expect(await command('show', ':a')).toBe('blocked');
  await command('config', '--unset', 'remote.pushDefault');

  const hook = '.git/hooks/post-commit';
  await write(hook, '#!/bin/sh\ngit branch --set-upstream-to=other/main\n');
  await chmod(join(root, hook), 0o755);
  const result = await publish('next');
  expect(result?.warning).toMatch(/Committed locally.*upstream/iu);
  expect(result?.pushFailed).toBeTrue();
  expect(await command('show', 'HEAD:a')).toBe('next');
  for (const name of ['origin', 'other'])
    expect((await git(join(temp, name), ['rev-parse', 'HEAD'])).trim()).toBe(before.head);

  await write(hook, '#!/bin/sh\ngit remote set-url --push other "$(git remote get-url origin)"\n');
  expect((await publish('retargeted'))?.warning).toMatch(/Committed locally.*destination/iu);
  expect((await git(join(temp, 'origin'), ['rev-parse', 'HEAD'])).trim()).toBe(before.head);

  await command('config', '--unset', 'remote.other.pushurl');
  await write(hook, '#!/bin/sh\necho changed > b\ngit add b\n');
  const altered = await publish('altered');
  expect(altered?.warning).toContain('Review');
  expect(altered?.pushFailed).toBeUndefined();
  await unlink(join(root, hook));
  expect((await publish('reviewed'))?.warning).toBeUndefined();
  expect(await git(join(temp, 'other'), ['show', 'HEAD:a'])).toBe('reviewed');
  await command('push', '-qu', 'other', 'main:topic/main');
  await expect(publish('wrong branch')).rejects.toThrow('Upstream');
  expect(await command('show', 'HEAD:a')).toBe('reviewed');
});

async function updateSubmodule() {
  const source = join(temp, 'lib.git');
  const lib = join(root, 'lib');
  await command('commit', '--allow-empty', '-qm', 'initial');
  await git(temp, ['clone', '--bare', '-q', root, source]);
  await command('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source, 'lib');
  await command('commit', '-qm', 'base');
  await git(lib, ['commit', '--allow-empty', '-qm', 'unpublished']);
  return { source, lib };
}

test('Submodule diffs show both commits with custom display settings', async () => {
  const { source, lib } = await updateSubmodule();
  await command('config', 'diff.submodule', 'log');
  const before = (await git(source, ['rev-parse', 'HEAD'])).trim();
  const after = (await status(lib)).head;
  async function checkCommits(side: Side) {
    const p = await patch({ root, side, file: (await status(root))[side][0]! });
    expect(p.partial).toBeFalse();
    expect(p.raw).toContain('-Subproject commit ' + before);
    expect(p.raw).toContain('+Subproject commit ' + after);
  }
  await checkCommits('changes');
  await command('add', 'lib');
  await command('config', 'submodule.lib.ignore', 'all');
  await checkCommits('staged');
});

test('Push checks unpublished submodule commits without pushing them', async () => {
  const { source, lib } = await updateSubmodule();
  const remote = join(temp, 'origin.git');
  await git(temp, ['init', '--bare', '-q', '-b', 'main', remote]);
  await command('remote', 'add', 'origin', remote);
  await command('push', '-q', '-u', 'origin', 'main');
  const base = await command('rev-parse', 'HEAD');
  const published = await git(source, ['rev-parse', 'HEAD']);
  await command('add', 'lib');
  await command('commit', '-qm', 'update lib');
  const s = await status(root);
  for (const mode of ['check', 'on-demand', 'only']) {
    await command('config', 'push.recurseSubmodules', mode);
    await expect(push(root, s)).rejects.toThrow(mode === 'only' ? /only.*terminal/u : /lib/u);
  }
  await command('config', '--unset', 'push.recurseSubmodules');
  await command('config', 'submodule.recurse', 'true');
  await expect(push(root, s)).rejects.toThrow('lib');
  expect(await git(remote, ['rev-parse', 'HEAD'])).toBe(base);
  expect(await git(source, ['rev-parse', 'HEAD'])).toBe(published);

  await git(lib, ['push', '-q']);
  await command('config', 'push.recurseSubmodules', 'check');
  await push(root, s);
  expect((await git(remote, ['rev-parse', 'HEAD'])).trim()).toBe(s.head);
});

test('Fetch updates tracking refs, Pull only fast-forwards and keeps local edits', async () => {
  await write('a', 'base');
  await command('add', 'a');
  await command('commit', '-qm', 'base');
  const clone = join(temp, 'clone');
  await git(temp, ['clone', '-q', root, clone]);
  const sync = async (kind: 'fetch' | 'pull') =>
    await edit({ kind, root: clone, revision: await status(clone) });
  const before = await status(clone);
  await write('new', 'upstream');
  await command('add', 'new');
  await command('commit', '-qm', 'upstream');
  await git(clone, ['config', 'branch.main.mergeOptions', '--verify-signatures']);
  await expect(sync('pull')).rejects.toThrow(/mergeOptions.*terminal/u);
  expect(await status(clone)).toMatchObject({ head: before.head, behind: 0 });
  await git(clone, ['config', '--unset', 'branch.main.mergeOptions']);
  await sync('fetch');
  expect(await status(clone)).toMatchObject({ head: before.head, behind: 1 });
  const path = join(clone, 'new');
  expect(await Bun.file(path).exists()).toBeFalse();

  await Bun.write(join(clone, '.gitignore'), 'new\n');
  await Bun.write(path, 'ignored');
  await expect(sync('pull')).rejects.toThrow('new');
  expect(await Bun.file(path).text()).toBe('ignored');
  await unlink(path);
  await git(clone, ['config', 'pull.rebase', 'true']);
  await git(clone, ['config', 'pull.autostash', 'true']);
  await Bun.write(join(clone, 'a'), 'local edit');
  await sync('pull');
  expect((await status(clone)).head).toBe((await status(root)).head);
  expect(await Bun.file(path).text()).toBe('upstream');
  expect(await Bun.file(join(clone, 'a')).text()).toBe('local edit');

  await git(clone, ['commit', '-qam', 'local']);
  const local = await status(clone);
  await command('commit', '--allow-empty', '-qm', 'diverged');
  await expect(sync('pull')).rejects.toThrow('fast-forward');
  expect(await status(clone)).toMatchObject({ head: local.head, ahead: 1, behind: 1 });
  await expect(edit({ kind: 'pull', root, revision: await status(root) })).rejects.toThrow(
    'upstream'
  );
});

test('Switch uses only local branches and refuses to overwrite the working copy', async () => {
  const change = async (branch: string, create = false) =>
    await edit({ kind: 'switch', root, revision: await status(root), branch, create });
  expect(await branches(root)).toEqual([]);
  await write('a', 'base');
  await command('add', 'a');
  await command('commit', '-qm', 'base');
  await command('update-ref', 'refs/remotes/origin/other', 'HEAD');
  await command('tag', 'v1');
  await write('a', 'on feature');
  await change('feature/one', true);
  expect((await status(root)).branch).toBe('feature/one');
  expect(await Bun.file(join(root, 'a')).text()).toBe('on feature');
  await write('new', 'feature');
  await command('add', 'a', 'new');
  await command('commit', '-qm', 'feature');
  await change('main');
  expect(await branches(root)).toEqual(['feature/one', 'main']);
  expect((await branchChoices(root)).previous).toBe('feature/one');
  for (const name of ['-', '@{-1}', 'other', 'origin/other', 'v1'])
    await expect(change(name)).rejects.toThrow();
  for (const name of ['@{-1}', '-f', 'main']) await expect(change(name, true)).rejects.toThrow();
  await write('a', 'keep');
  await expect(change('feature/one')).rejects.toThrow();
  expect(await Bun.file(join(root, 'a')).text()).toBe('keep');
  await command('restore', 'a');
  await write('.gitignore', 'new\n');
  await write('new', 'ignored');
  await expect(change('feature/one')).rejects.toThrow();
  expect(await Bun.file(join(root, 'new')).text()).toBe('ignored');
  expect((await status(root)).branch).toBe('main');
});

test('Staging a worktree rename includes the deletion at the old path', async () => {
  await write('old.ts', 'original\n');
  await command('add', 'old.ts');
  await command('commit', '-qm', 'base');
  await unlink(join(root, 'old.ts'));
  await write('new.ts', 'original\n');
  await command('add', '-N', 'new.ts');
  const s = await status(root);
  expect(s.changes).toMatchObject([{ code: 'R', oldPath: 'old.ts', path: 'new.ts' }]);
  await move(s, 'changes');
  expect(await command('ls-files')).toBe('new.ts\n');
  expect((await status(root)).changes).toHaveLength(0);
});

test('Staging a conflict requires resolving its markers first', async () => {
  await write('a', 'base\n');
  await command('add', 'a');
  await command('commit', '-qm', 'base');
  await command('switch', '-qc', 'other');
  await write('a', 'other\n');
  await command('commit', '-qam', 'other');
  await command('switch', '-q', 'main');
  await write('a', 'main\n');
  await command('commit', '-qam', 'main');
  await expect(command('merge', 'other')).rejects.toThrow();
  await write('sibling/work.ts', 'independent');
  const mixed = await status(root);
  await expect(move(mixed, 'changes')).rejects.toThrow(/conflict/iu);
  await edit({
    kind: 'files',
    root,
    side: 'changes',
    revision: mixed,
    all: true,
    files: mixed.changes.filter(file => file.path.startsWith('sibling/')),
  });
  expect(await command('show', ':sibling/work.ts')).toBe('independent');
  const conflict = await status(root);
  await expect(move(conflict, 'changes')).rejects.toThrow('conflict marker');
  expect(await command('ls-files', '-u')).not.toBe('');
  await write('a', 'resolved\n');
  await move(conflict, 'changes');
  expect(await command('show', ':a')).toBe('resolved\n');
  expect(await command('ls-files', '-u')).toBe('');
});

test('A final bare carriage return survives staging', async () => {
  await write('a', 'old\n');
  await command('add', 'a');
  await write('a', 'new\r');
  const revision = await status(root);
  const target = { root, side: 'changes' as const, file: revision.changes[0]! };
  const p = await patch(target);
  if (p.partial)
    await edit({ kind: 'region', target, revision, raw: p.raw, region: regions(p.raw)[0]! });
  else await move(revision, 'changes');
  expect(await command('show', ':a')).toBe('new\r');
});

const emptyCommit = (title: string) => command('commit', '--allow-empty', '-qm', title);
const approve = () => true;

test('Undo keeps the index and working edits and only reuses the message after confirmation', async () => {
  await emptyCommit('base');
  const parent = (await status(root)).head;
  await write('file', 'committed');
  await command('add', 'file');
  await command('commit', '-qm', 'Summary\n\nFull body');
  await write('file', 'staged');
  await command('add', 'file');
  await write('file', 'working');
  const revision = await status(root);
  const action = { kind: 'undo' as const, root, revision };
  expect(await edit(action, undefined, () => false)).toBeUndefined();
  expect((await status(root)).head).toBe(revision.head);
  await expect(
    edit(action, undefined, async () => {
      await command('update-ref', 'refs/remotes/other/topic', 'HEAD');
      return true;
    })
  ).rejects.toThrow('changed');
  const result = await edit(action, undefined, (_, message) => {
    for (const word of [
      root,
      'main',
      'Summary',
      revision.head.slice(0, 7),
      'staged',
      'working',
      'remote',
    ])
      expect(message).toContain(word);
    return true;
  });
  expect(result).toEqual({ head: parent, draft: 'Summary\n\nFull body' });
  expect((await status(root)).head).toBe(parent);
  expect(await command('show', ':file')).toBe('staged');
  expect(await Bun.file(join(root, 'file')).text()).toBe('working');
  await expect(edit(action, undefined, approve)).rejects.toThrow('revision');
});

test('A branch named (detached) can be reviewed and is distinct from a detached HEAD', async () => {
  await emptyCommit('Example');
  await command('switch', '-qc', '(detached)');
  const attached = await status(root);
  expect(attached.branch).toBe('(detached)');
  expect((await lastCommit(root, attached)).title).toBe('Example');
  await command('switch', '--detach', '-q');
  const detached = await status(root);
  expect(detached.branch).toBeNull();
  await expect(lastCommit(root, attached)).rejects.toThrow('revision');
  await expect(lastCommit(root, detached)).rejects.toThrow('local branch');
});

test('History rewrites reject a stale review, detached HEAD, shallow boundary and resolved operations', async () => {
  await emptyCommit('first');
  const first = await status(root);
  await expect(edit({ kind: 'undo', root, revision: first }, undefined, approve)).rejects.toThrow(
    'parent'
  );
  await emptyCommit('last');
  const revision = await status(root);
  const amend = { kind: 'amend' as const, root, revision, message: 'changed', published: false };
  await expect(edit({ ...amend, revision: first })).rejects.toThrow('revision');
  const undo = { kind: 'undo' as const, root, revision };
  await expect(
    edit(undo, undefined, async () => {
      await write('extra', 'staged');
      await command('add', 'extra');
      return true;
    })
  ).rejects.toThrow('changed');
  for (const marker of [
    'sequencer/todo',
    'BISECT_START',
    'MERGE_HEAD',
    'rebase-merge/interactive',
  ]) {
    await write('.git/' + marker, revision.head + '\n');
    await expect(edit(amend)).rejects.toThrow('progress');
    await expect(edit(undo, undefined, approve)).rejects.toThrow('progress');
    await rm(join(root, '.git', marker.split('/')[0]!), { recursive: true });
  }
  const clone = join(temp, 'clone');
  await git(temp, ['clone', '-q', '--depth=1', 'file://' + root, clone]);
  const shallow = await status(clone);
  expect((await details(clone, shallow.head)).base).toBe('shallow boundary');
  await git(clone, ['switch', '--orphan', 'new-root']);
  await git(clone, ['commit', '--allow-empty', '-qm', 'root']);
  expect((await details(clone, (await status(clone)).head)).base).toBe('root');
  await git(clone, ['switch', 'main']);
  await expect(edit({ ...amend, root: clone, revision: shallow })).rejects.toThrow('shallow');
  await expect(
    edit({ ...undo, root: clone, revision: shallow }, undefined, approve)
  ).rejects.toThrow('shallow');
  await command('switch', '--detach', '-q');
  const detached = await status(root);
  await expect(edit({ ...amend, revision: detached })).rejects.toThrow('local branch');
  await expect(edit({ ...undo, revision: detached }, undefined, approve)).rejects.toThrow(
    'local branch'
  );
  expect(detached.head).toBe(revision.head);
});

test('Resolving the last conflict still leaves the cherry-pick in progress', async () => {
  async function save(text: string) {
    await write('file', text);
    await command('add', 'file');
    await command('commit', '-qm', text);
  }
  await save('base');
  await command('switch', '-qc', 'topic');
  await save('topic');
  await command('switch', '-q', 'main');
  await save('current');
  await expect(command('cherry-pick', 'topic')).rejects.toThrow();
  await write('file', 'resolved');
  await command('add', 'file');
  const revision = await status(root);
  expect(revision.changes).toEqual([]);
  await expect(edit({ kind: 'undo', root, revision }, undefined, approve)).rejects.toThrow(
    'progress'
  );
  await expect(
    edit({ kind: 'amend', root, revision, message: 'new', published: false })
  ).rejects.toThrow('progress');
  expect(await status(root)).toEqual(revision);
  await command('cherry-pick', '--continue');
  expect(await command('show', 'HEAD:file')).toBe('resolved');
});

test('Editing the message keeps a root or empty commit and respects hooks, signing and publication', async () => {
  await emptyCommit('old\n\nBody');
  const revision = await status(root);
  const before = await lastCommit(root, revision);
  expect(before.message).toBe('old\n\nBody\n');
  const amend = {
    kind: 'amend' as const,
    root,
    revision,
    published: false,
    message: 'new\n\n# Keep me',
  };
  for (const message of [before.message, '  ', before.message.trim()])
    await expect(edit({ ...amend, message })).rejects.toThrow();
  await command('update-ref', 'refs/remotes/origin/main', 'HEAD');
  expect((await lastCommit(root, revision)).published).toBe(true);
  await expect(edit(amend)).rejects.toThrow('Publication');
  amend.published = true;
  await command('config', 'gpg.program', '/usr/bin/false');
  await command('config', 'commit.gpgSign', 'true');
  await expect(edit(amend)).rejects.toThrow();
  expect((await status(root)).head).toBe(revision.head);
  await command('config', 'commit.gpgSign', 'false');
  await write('a', 'staged');
  await command('add', 'a');
  await write('a', 'working');
  const tree = await command('show', '-s', '--format=%T %P');
  expect((await edit(amend))?.warning).toBeUndefined();
  expect(await command('show', '-s', '--format=%T %P')).toBe(tree);
  expect((await lastCommit(root, await status(root))).message).toBe(amend.message + '\n');
  expect(await command('show', ':a')).toBe('staged');
  expect(await Bun.file(join(root, 'a')).text()).toBe('working');
  await emptyCommit('include staged');
  await emptyCommit('empty');
  const spaced = await status(root);
  await edit({ ...amend, revision: spaced, message: '  empty', published: false });
  await edit({ ...amend, revision: await status(root), message: 'empty', published: false });
  expect(await command('log', '-1', '--format=%B')).toBe('empty\n\n');
  const hook = '.git/hooks/commit-msg';
  await write(hook, '#!/bin/sh\necho added >> "$1"\n');
  await chmod(join(root, hook), 0o755);
  const result = await edit({ ...amend, revision: await status(root), published: false });
  expect(result?.warning).toContain('Review');
  expect((await lastCommit(root, await status(root))).message).toContain('added');
});

test('The previous branch preserves Unicode separators and ignores a detached checkout', async () => {
  await emptyCommit('base');
  await command('branch', 'topic');
  await command('switch', '-qc', 'topic\u2028');
  await command('switch', '-q', 'main');
  expect((await branchChoices(root)).previous).toBe('topic\u2028');
  await command('switch', '--detach', '-q');
  await command('switch', '-q', 'main');
  expect((await branchChoices(root)).previous).toBeUndefined();
});

test('History walks a fixed merge graph across pages, reads literal paths and only edits the merge message', async () => {
  const empty = await history(root, await status(root));
  expect((await historyPage(root, empty, 'all', 0)).commits).toEqual([]);
  const path = 'line\nbreak\tname';
  await write(path, 'old');
  await command('add', path);
  await command('commit', '-qm', 'root\n\nFull message');
  const base = (await status(root)).head;
  expect(await details(root, base)).toMatchObject({
    base: 'root',
    message: 'root\n\nFull message\n',
    body: 'Full message',
    files: [{ path, code: 'A' }],
  });
  await command('switch', '-qc', 'zzz');
  await command('mv', path, 'renamed');
  await command('commit', '-qm', 'renamed');
  await command('switch', '-q', 'main');
  expect(await branchChoices(root)).toEqual({ names: ['zzz', 'main'], previous: 'zzz' });
  for (const branch of ['main', 'zzz']) {
    const tree = (await command('rev-parse', branch + '^{tree}')).trim();
    let parent = branch;
    for (let i = 0; i < 51; i++)
      parent = (await command('commit-tree', tree, '-p', parent, '-m', 'row ' + i)).trim();
    await command('update-ref', 'refs/heads/' + branch, parent);
  }
  await command('merge', '--no-ff', '-qm', 'merge', 'zzz');
  const revision = await status(root);
  const snapshot = await history(root, revision);
  const expected = (await command('rev-list', '--topo-order', 'HEAD')).trim().split('\n');
  const first = await historyPage(root, snapshot, 'all', 0);
  expect(first.commits[0]).toMatchObject({ title: 'merge', author: 'Example', oid: revision.head });
  expect(await details(root, revision.head)).toMatchObject({
    base: 'first parent',
    files: [{ code: 'R', path: 'renamed', oldPath: path }],
  });
  await expect(edit({ kind: 'undo', root, revision }, undefined, approve)).rejects.toThrow(
    'parent'
  );
  const original = await command('show', '-s', '--format=%T %P');
  expect(
    (await edit({ kind: 'amend', root, revision, published: false, message: 'Edited merge' }))
      ?.warning
  ).toBeUndefined();
  expect(await command('show', '-s', '--format=%T %P')).toBe(original);
  await emptyCommit('later');
  const second = await historyPage(root, snapshot, 'all', first.next!);
  const third = await historyPage(root, snapshot, 'all', second.next!);
  expect([...first.commits, ...second.commits, ...third.commits].map(c => c.oid)).toEqual(expected);
  expect(third.next).toBeUndefined();
  const filtered = await historyPage(root, snapshot, 'all', 0, 'ROW');
  const next = await historyPage(root, snapshot, 'all', filtered.next!, 'ROW');
  const rows = [...first.commits, ...second.commits, ...third.commits].filter(c =>
    c.title.startsWith('row ')
  );
  expect([...filtered.commits, ...next.commits]).toEqual(rows.slice(0, 100));
  await command('branch', '-D', 'zzz');
  expect((await branchChoices(root)).previous).toBeUndefined();
});

test('An oversized path list still leaves the commit message and comparison available', async () => {
  const blob = (await git(root, ['hash-object', '-w', '--stdin'], 'content')).trim();
  const entries = Array.from(
    { length: 8192 },
    (_, i) => `100644 blob ${blob}\t${String(i).padStart(128, '0')}\n`
  );
  const tree = (await git(root, ['mktree'], entries.join(''))).trim();
  const oid = (await command('commit-tree', tree, '-m', 'Import\n\nFull message')).trim();
  expect(await details(root, oid)).toEqual({
    base: 'root',
    message: 'Import\n\nFull message\n',
    body: 'Full message',
    files: null,
  });
});

test('History searches literal message text in the pinned range, excluding authors and notes', async () => {
  await command('config', 'grep.patternType', 'extended');
  await emptyCommit('Update [42] with --all\n\nКнопка');
  await command('notes', 'add', '-m', 'Annotation');
  const snapshot = await history(root, await status(root));
  await emptyCommit('More [42] with --all');
  for (const search of ['[42]', '--all', 'кнопка']) {
    const page = await historyPage(root, snapshot, 'all', 0, search);
    expect(page.commits.map(c => c.oid)).toEqual([snapshot.head]);
  }
  for (const search of ['.*', 'Example', 'Annotation'])
    expect((await historyPage(root, snapshot, 'all', 0, search)).commits).toEqual([]);
  for (const search of ['x\ny', 'x\ry', 'x\0y'])
    await expect(historyPage(root, snapshot, 'all', 0, search)).rejects.toThrow('single line');
});

test('History reads encoded messages and writes UTF-8 for both commit and amend', async () => {
  await command('config', 'i18n.commitEncoding', 'ISO-8859-1');
  await write('.git/message', Buffer.from('Café', 'latin1'));
  await command('commit', '--allow-empty', '-qF', '.git/message');
  const revision = await status(root);
  const page = await historyPage(root, await history(root, revision), 'all', 0, 'Café');
  expect(page.commits.map(c => c.title)).toEqual(['Café']);
  expect((await details(root, revision.head)).message).toBe('Café\n');
  const message = 'Кофе';
  await edit({ kind: 'amend', root, revision, message, published: false });
  expect((await lastCommit(root, await status(root))).message).toBe(message + '\n');
  await write('a', 'file');
  await command('add', 'a');
  await commit(await status(root), 'Thé');
  expect(await command('log', '--encoding=UTF-8', '--format=%s')).toBe('Thé\nКофе\n');
});

test('Local history remains available when the configured upstream is missing', async () => {
  await emptyCommit('local');
  await command('remote', 'add', 'origin', join(temp, 'missing'));
  await command('config', 'branch.main.remote', 'origin');
  await command('config', 'branch.main.merge', 'refs/heads/gone');
  const revision = await status(root);
  expect(revision.upstream).toBe('origin/gone');
  expect(revision.ahead).toBeUndefined();
  expect(revision.behind).toBeUndefined();
  const snapshot = await history(root, revision);
  expect(snapshot.upstream).toBeUndefined();
  expect((await historyPage(root, snapshot, 'all', 0)).commits[0]?.oid).toBe(revision.head);
});

test('Incoming and outgoing pin both endpoints and branch creation never switches, tracks or overwrites', async () => {
  await emptyCommit('base');
  const remote = join(temp, 'remote');
  await git(temp, ['clone', '--bare', '-q', root, remote]);
  await command('remote', 'add', 'origin', remote);
  await command('push', '-qu', 'origin', 'main');
  const incoming = (
    await command('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'from upstream')
  ).trim();
  await command('update-ref', 'refs/remotes/origin/main', incoming);
  await emptyCommit('local');
  const revision = await status(root);
  const snapshot = await history(root, revision);
  expect(snapshot.upstream).toMatchObject({ ahead: 1, behind: 1, oid: incoming });
  await command('branch', incoming, 'HEAD');
  await command('update-ref', 'refs/remotes/origin/main', 'HEAD');
  expect((await historyPage(root, snapshot, 'incoming', 0)).commits.map(c => c.title)).toEqual([
    'from upstream',
  ]);
  expect((await historyPage(root, snapshot, 'outgoing', 0)).commits.map(c => c.title)).toEqual([
    'local',
  ]);
  expect((await historyPage(root, snapshot, 'outgoing', 0, 'upstream')).commits).toEqual([]);
  expect(
    (await historyPage(root, snapshot, 'incoming', 0, 'upstream')).commits.map(c => c.oid)
  ).toEqual([incoming]);
  await command('config', 'branch.autoSetupMerge', 'always');
  const action = { kind: 'branch' as const, root, revision, branch: 'from/history', oid: incoming };
  await edit(action);
  expect((await status(root)).branch).toBe('main');
  expect((await command('rev-parse', 'from/history')).trim()).toBe(incoming);
  expect(await command('for-each-ref', '--format=%(upstream)', 'refs/heads/from/history')).toBe(
    '\n'
  );
  await expect(edit({ ...action, oid: revision.head })).rejects.toThrow();
  await expect(edit({ ...action, oid: 'HEAD', branch: 'bad' })).rejects.toThrow();
  await expect(edit({ ...action, branch: '@{-1}' })).rejects.toThrow();
  await command('config', 'branch.orphan.remote', 'origin');
  await command('config', 'branch.orphan.merge', 'refs/heads/main');
  await expect(edit({ ...action, branch: 'orphan' })).rejects.toThrow('upstream settings');
  expect(await command('branch', '--list', 'orphan')).toBe('');
  expect((await command('rev-parse', 'from/history')).trim()).toBe(incoming);
});

test('A shallow fetch cannot authorize a force push with incomplete incoming history', async () => {
  await emptyCommit('base');
  const clone = join(temp, 'clone');
  await git(temp, ['clone', '-q', root, clone]);
  await emptyCommit('missing');
  await emptyCommit('tip');
  await git(clone, ['fetch', '--depth=1', 'origin']);
  const revision = await status(clone);
  expect((await history(clone, revision)).upstream?.behind).toBe(1);
  await expect(reviewPush(clone, revision)).rejects.toThrow('shallow');
});

test('Only a reviewed lease can replace the upstream after undo, even with no outgoing commits', async () => {
  await emptyCommit('base');
  const remote = join(temp, 'private-destination');
  const other = join(temp, 'other');
  await git(temp, ['init', '--bare', '-q', '-b', 'main', remote]);
  await command('remote', 'add', 'origin', remote);
  await emptyCommit('published');
  const published = (await status(root)).head;
  await command('push', '-qu', 'origin', 'main');
  await git(temp, ['clone', '-q', '--bare', remote, other]);
  await edit({ kind: 'undo', root, revision: await status(root) }, undefined, approve);
  const revision = await status(root);
  expect(revision.ahead).toBe(0);
  expect(revision.behind).toBe(1);
  const review = await reviewPush(root, revision);
  expect(review).toMatchObject({
    head: revision.head,
    remote: 'origin',
    ref: 'refs/heads/main',
    upstream: { oid: published, behind: 1 },
  });
  expect(JSON.stringify(review)).not.toContain(remote);
  expect((await historyPage(root, review, 'incoming', 0)).commits.map(c => c.title)).toEqual([
    'published',
  ]);
  expect(
    (await historyPage(root, review, 'incoming', 0, 'missing')).commits.map(c => c.title)
  ).toEqual(['published']);
  const force = (lease: string) => edit({ kind: 'forcePush', root, revision, lease });
  const upstream = async () => (await git(remote, ['rev-parse', 'HEAD'])).trim();
  await expect(force('')).rejects.toThrow('changed');
  await command('remote', 'set-url', 'origin', other);
  await expect(force(review.lease)).rejects.toThrow('changed');
  expect((await git(other, ['rev-parse', 'HEAD'])).trim()).toBe(published);
  await command('remote', 'set-url', 'origin', remote);
  await command('config', 'remote.origin.mirror', 'true');
  await expect(force(review.lease)).rejects.toThrow('Remote is a mirror');
  await command('config', '--unset', 'remote.origin.mirror');
  const hook = '.git/hooks/pre-push';
  await write(hook, "#!/bin/sh\necho 'review required' >&2\nexit 1\n");
  await chmod(join(root, hook), 0o755);
  const rejected = force(review.lease);
  await expect(rejected).rejects.toThrow('review required');
  await expect(rejected).rejects.not.toThrow(remote);
  await unlink(join(root, hook));
  expect(await upstream()).toBe(published);
  await command('config', 'remote.origin.receivepack', 'git-receive-pack');
  await expect(force(review.lease)).rejects.toThrow('changed');
  await command('config', '--unset', 'remote.origin.receivepack');
  await command('switch', '-qc', 'changed');
  await expect(force(review.lease)).rejects.toThrow('revision');
  await command('switch', '-q', 'main');
  expect(await upstream()).toBe(published);
  const next = (
    await git(remote, ['commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'someone else'])
  ).trim();
  await git(remote, ['update-ref', 'refs/heads/main', next]);
  await expect(force(review.lease)).rejects.toThrow('Fetch');
  expect(await upstream()).toBe(next);
  await command('fetch', 'origin');
  await expect(force(review.lease)).rejects.toThrow('changed');
  expect(await upstream()).toBe(next);
  await command('tag', '-a', 'private', '-m', 'local');
  await command('config', 'push.followTags', 'true');
  await command('branch', revision.head, published);
  await force((await reviewPush(root, revision)).lease);
  expect(await upstream()).toBe(revision.head);
  expect(await git(remote, ['tag'])).toBe('');
  expect((await status(root)).behind).toBe(0);
});

test('Bulk discard skips an unresolved merge and a changed submodule', async () => {
  const { lib } = await updateSubmodule();
  const submoduleHead = (await status(lib)).head;
  await write('plain', 'original');
  await write('conflict', 'base');
  await command('add', 'plain', 'conflict');
  await command('commit', '-qm', 'base files');
  await command('switch', '-qc', 'other');
  await write('conflict', 'other');
  await command('commit', '-qm', 'other', '--', 'conflict');
  await command('switch', '-q', 'main');
  await write('conflict', 'main');
  await command('commit', '-qm', 'main', '--', 'conflict');
  await expect(command('merge', 'other')).rejects.toThrow();
  const markers = await Bun.file(join(root, 'conflict')).text();
  const unmerged = await command('ls-files', '-u');
  await write('plain', 'edited');
  const revision = await status(root);
  expect(revision.changes.some(file => file.conflict)).toBeTrue();
  expect(revision.changes.some(file => file.submodule)).toBeTrue();
  await discard(
    { kind: 'discardTracked', root, revision, files: revision.changes },
    approve,
    () => false
  );
  expect(await Bun.file(join(root, 'plain')).text()).toBe('original');
  expect(await Bun.file(join(root, 'conflict')).text()).toBe(markers);
  expect(await command('ls-files', '-u')).toBe(unmerged);
  expect((await status(lib)).head).toBe(submoduleHead);
});

test('Bulk discard rechecks every tracked file and preserves staged, untracked, ignored and unsupported changes', async () => {
  const name = ':(glob)** [1]\nfile';
  await write(name, 'base');
  await write('gone', 'base');
  await write('.gitignore', 'ignored\n');
  await symlink('gone', join(root, 'link'));
  await command('add', '.');
  await command('commit', '-qm', 'first');
  await write(name, 'staged');
  await command('add', '--', literalPath(name));
  await write(name, 'unstaged');
  await write('ignored', 'keep');
  await write('untracked', 'keep');
  for (const path of ['ita', 'deleted-ita']) await write(path, 'new');
  await command('add', '-N', 'ita', 'deleted-ita');
  for (const path of ['gone', 'deleted-ita', 'link']) await unlink(join(root, path));
  const revision = await status(root);
  const request = { kind: 'discardTracked' as const, root, revision, files: revision.changes };
  const run = (confirm: Confirm) =>
    discard(request, confirm, () => {
      throw new Error('Unexpected trash');
    });
  await run((_, message) => {
    expect(message).toContain('2 tracked files');
    expect(message).toContain('cannot be undone');
    return false;
  });
  expect(await Bun.file(join(root, name)).text()).toBe('unstaged');
  await expect(
    run(async () => {
      await write(name, 'saved during confirmation');
      return true;
    })
  ).rejects.toThrow('changed');
  expect(await Bun.file(join(root, name)).text()).toBe('saved during confirmation');
  expect(await Bun.file(join(root, 'gone')).exists()).toBe(false);
  await run(approve);
  expect(await Bun.file(join(root, name)).text()).toBe('staged');
  expect(await command('show', ':' + name)).toBe('staged');
  expect(await Bun.file(join(root, 'gone')).text()).toBe('base');
  for (const path of ['untracked', 'ignored'])
    expect(await Bun.file(join(root, path)).text()).toBe('keep');
  expect((await status(root)).changes.map(f => f.path).toSorted()).toEqual([
    'deleted-ita',
    'ita',
    'link',
    'untracked',
  ]);
});

test('Discard skips deleted intent-to-add paths after a rename and files below a blocked folder', async () => {
  await write('source', 'original');
  await write('folder/file', 'tracked');
  await write('linked/file', 'tracked');
  await write('other', 'base');
  await command('add', '.');
  await command('commit', '-qm', 'base');
  await command('mv', 'source', 'destination');
  await write('source', 'temporary');
  await command('add', '-N', 'source');
  await unlink(join(root, 'source'));
  await rm(join(root, 'folder'), { recursive: true });
  await write('folder', 'keep');
  await rm(join(root, 'linked'), { recursive: true });
  await symlink(temp, join(root, 'linked'));
  await write('other', 'working');
  const revision = await status(root);
  expect(revision.staged[0]).toMatchObject({ code: 'R', oldPath: 'source' });
  await discard(
    { kind: 'discardTracked', root, revision, files: revision.changes },
    (_, message) => {
      expect(message).toContain('1 tracked file in');
      return true;
    },
    () => false
  );
  expect(await Bun.file(join(root, 'source')).exists()).toBeFalse();
  expect(await Bun.file(join(root, 'folder')).text()).toBe('keep');
  expect(await Bun.file(join(temp, 'file')).exists()).toBeFalse();
  expect(await Bun.file(join(root, 'other')).text()).toBe('base');
  expect((await status(root)).staged).toEqual(revision.staged);
});

test('Bulk discard refuses a replaced directory or index, and tracked-only staging leaves new files alone', async () => {
  await write('a', 'base');
  await write('b', 'base');
  await command('add', '.');
  await command('commit', '-qm', 'base');
  await write('a', 'working');
  await unlink(join(root, 'b'));
  await write('untracked', 'keep');
  const revision = await status(root);
  const request = { kind: 'discardTracked' as const, root, revision, files: revision.changes };
  await expect(
    discard(
      request,
      async () => {
        await write('b/only copy', 'keep');
        return true;
      },
      () => false
    )
  ).rejects.toThrow();
  expect(await Bun.file(join(root, 'b/only copy')).text()).toBe('keep');
  expect(await Bun.file(join(root, 'a')).text()).toBe('working');
  await discard(
    request,
    (_, message) => {
      expect(message).toContain('1 tracked file in');
      return true;
    },
    () => false
  );
  expect(await Bun.file(join(root, 'a')).text()).toBe('base');
  expect(await Bun.file(join(root, 'b/only copy')).text()).toBe('keep');
  await write('a', 'working');
  await rm(join(root, 'b'), { recursive: true });
  await expect(
    discard(
      request,
      async () => {
        await command('add', 'a');
        await write('a', 'later');
        return true;
      },
      () => false
    )
  ).rejects.toThrow();
  expect(await Bun.file(join(root, 'a')).text()).toBe('later');
  const s = await status(root);
  await edit({
    kind: 'files',
    root,
    revision: s,
    side: 'changes',
    all: true,
    files: s.changes.filter(f => f.code !== '?'),
  });
  expect((await status(root)).changes).toEqual([{ path: 'untracked', code: '?' }]);
  expect(await command('show', ':a')).toBe('later');
  expect((await status(root)).staged.map(f => f.code)).toEqual(['M', 'D']);
});

test('Patch editability allows exact UTF-8 LF/CRLF files, explains refusals, and hides unsupported kinds', async () => {
  const editOf = async (path: string, side: Side = 'changes') => {
    const file = (await status(root))[side].find(f => f.path === path)!;
    return (await patch({ root, side, file })).edit;
  };

  // Ready: untracked, empty new, modified, staged-only, CRLF, BOM, modified-to-empty, rename with content change.
  await write('lf.txt', 'one\ntwo\n');
  await write('empty.txt', '');
  await write('crlf.txt', 'one\r\ntwo\r\n');
  await write('bom.txt', '\uFEFFhello\r\nworld\r\n');
  expect(await editOf('lf.txt')).toEqual({});
  expect(await editOf('empty.txt')).toEqual({});
  expect(await editOf('crlf.txt')).toEqual({});
  expect(await editOf('bom.txt')).toEqual({});

  await command('add', 'lf.txt', 'empty.txt', 'crlf.txt', 'bom.txt');
  expect(await editOf('lf.txt', 'staged')).toEqual({});
  expect(await editOf('empty.txt', 'staged')).toEqual({});
  expect(await editOf('crlf.txt', 'staged')).toEqual({});
  expect(await editOf('bom.txt', 'staged')).toEqual({});

  await command('commit', '-qm', 'base');
  await write('lf.txt', 'one\nchanged\n');
  await write('crlf.txt', '');
  expect(await editOf('lf.txt')).toEqual({});
  expect(await editOf('crlf.txt')).toEqual({});
  await command('mv', 'bom.txt', 'renamed-edited.txt');
  await write('renamed-edited.txt', '\uFEFFhello\r\nedited\r\n');
  await command('add', 'renamed-edited.txt');
  expect(await editOf('renamed-edited.txt', 'staged')).toEqual({});

  // Disabled with reason: mixed line endings, lone CR, EOF lone CR, non-UTF-8, Git filter, autocrlf, >5 MiB.
  await write('mixed.txt', 'a\r\nb\n');
  await write('cr.txt', 'a\rb\n');
  await write('eof-cr.txt', 'hello\r');
  await write('latin1.txt', Buffer.from([0x61, 0xff, 0x0a]));
  expect((await editOf('mixed.txt'))?.reason).toContain('line endings');
  expect((await editOf('cr.txt'))?.reason).toContain('line endings');
  expect((await editOf('eof-cr.txt'))?.reason).toContain('line endings');
  expect((await editOf('latin1.txt'))?.reason).toContain('UTF-8');

  await write('filtered.txt', 'base\n');
  await command('add', 'filtered.txt');
  await command('commit', '-qm', 'filtered base');
  await command('config', 'filter.mask.clean', 'sed s/secret/clean/g');
  await write('.git/info/attributes', 'filtered.txt filter=mask\n');
  await write('filtered.txt', 'secret\n');
  expect((await editOf('filtered.txt'))?.reason).toContain('differs');

  await write('eol.txt', 'a\nb\n');
  await command('add', 'eol.txt');
  await command('commit', '-qm', 'eol');
  await command('config', 'core.autocrlf', 'true');
  await write('eol.txt', 'a\r\nc\r\n');
  expect((await editOf('eol.txt'))?.reason).toContain('differs');
  await command('config', '--unset', 'core.autocrlf');

  const bigBase = 'line '.repeat(12) + '\n';
  const big = bigBase.repeat(90_000);
  await write('big.txt', big);
  expect((await editOf('big.txt'))?.reason).toContain('5 MiB');
  await command('add', 'big.txt');
  await write('big.txt', 'changed\n' + big.slice(bigBase.length));
  expect((await editOf('big.txt'))?.reason).toContain('5 MiB');

  // Absent: binary, deleted, pure rename, mode change, symlink, nested repo, submodule, conflict.
  await write('bin.dat', Buffer.from([0x00, 0x01, 0x02]));
  expect(await editOf('bin.dat')).toBeUndefined();
  await write('pure-rename.txt', 'same\n');
  await write('mode.txt', 'same\n');
  await write('del.txt', 'bye\n');
  await write('del-empty.txt', '');
  await symlink('mode.txt', join(root, 'link.txt'));
  await command('add', 'pure-rename.txt', 'mode.txt', 'del.txt', 'del-empty.txt', 'link.txt');
  await command('commit', '-qm', 'misc');
  await command('mv', 'pure-rename.txt', 'pure-renamed.txt');
  await chmod(join(root, 'mode.txt'), 0o755);
  await unlink(join(root, 'del.txt'));
  await unlink(join(root, 'del-empty.txt'));
  await unlink(join(root, 'link.txt'));
  await symlink('lf.txt', join(root, 'link.txt'));
  expect(await editOf('pure-renamed.txt', 'staged')).toBeUndefined();
  expect(await editOf('mode.txt')).toBeUndefined();
  expect(await editOf('del.txt')).toBeUndefined();
  expect(await editOf('del-empty.txt')).toBeUndefined();
  expect(await editOf('link.txt')).toBeUndefined();
  expect(
    (await patch({ root, side: 'changes', file: { path: 'del.txt', code: 'UU', conflict: true } }))
      .edit
  ).toBeUndefined();
  expect(
    (await patch({ root, side: 'changes', file: { path: 'sub', code: 'M', submodule: true } })).edit
  ).toBeUndefined();
  expect(
    (await patch({ root, side: 'changes', file: { path: 'nested/', code: '?' } })).edit
  ).toBeUndefined();
});

test('Save preserves mode, CRLF and BOM, detects stale or missing files, and refuses symlinks', async () => {
  await write('script.sh', '\uFEFF#!/bin/sh\r\necho one\r\n');
  await chmod(join(root, 'script.sh'), 0o755);
  await command('add', 'script.sh');
  await command('commit', '-qm', 'base');
  const revision = await status(root);
  const target = { root, side: 'changes' as const, file: { path: 'script.sh', code: 'M' } };
  const original = '\uFEFF#!/bin/sh\r\necho one\r\n';
  const updated = '\uFEFF#!/bin/sh\r\necho two\r\n';

  // Succeeds even after HEAD moves, keeps mode, and leaves index alone.
  await command('commit', '--allow-empty', '-qm', 'other commit');
  expect(
    await saveFile({ kind: 'save', target, revision, original, text: updated })
  ).toBeUndefined();
  expect(await Bun.file(join(root, 'script.sh')).bytes()).toEqual(Buffer.from(updated));
  expect((await lstat(join(root, 'script.sh'))).mode & 0o777).toBe(0o755);
  expect(await command('show', ':script.sh')).toBe(original);

  // Stale when bytes on disk changed.
  expect(await saveFile({ kind: 'save', target, revision, original, text: 'overwrite\n' })).toEqual(
    {
      stale: true,
    }
  );
  expect(await Bun.file(join(root, 'script.sh')).bytes()).toEqual(Buffer.from(updated));

  // Stale when file or parent folder is gone.
  await unlink(join(root, 'script.sh'));
  expect(
    await saveFile({ kind: 'save', target, revision, original: updated, text: 'x\n' })
  ).toEqual({
    stale: true,
  });
  expect(await Bun.file(join(root, 'script.sh')).exists()).toBeFalse();

  // Refuses symlinked parent folder and symlink file without touching external target.
  const outside = join(temp, 'outside');
  await mkdir(outside, { recursive: true });
  await Bun.write(join(outside, 'secret.txt'), 'keep\n');
  await symlink(outside, join(root, 'linked-dir'));
  await symlink(join(outside, 'secret.txt'), join(root, 'linked-file.txt'));
  await expect(
    saveFile({
      kind: 'save',
      target: { root, side: 'changes', file: { path: 'linked-dir/secret.txt', code: '?' } },
      revision,
      original: 'keep\n',
      text: 'pwned\n',
    })
  ).rejects.toThrow('symbolic link');
  await expect(
    saveFile({
      kind: 'save',
      target: { root, side: 'changes', file: { path: 'linked-file.txt', code: '?' } },
      revision,
      original: 'keep\n',
      text: 'pwned\n',
    })
  ).rejects.toThrow('symbolic link');
  expect(await Bun.file(join(outside, 'secret.txt')).text()).toBe('keep\n');

  // Refuses a registered root replaced by a symlink to another checkout.
  const otherCheckout = join(temp, 'other-checkout');
  await mkdir(otherCheckout, { recursive: true });
  await git(otherCheckout, ['init', '-q', '-b', 'main']);
  await Bun.write(join(otherCheckout, 'f.txt'), 'same\n');
  const linkedRoot = join(temp, 'linked-root');
  await symlink(otherCheckout, linkedRoot);
  await expect(
    saveFile({
      kind: 'save',
      target: { root: linkedRoot, side: 'changes', file: { path: 'f.txt', code: '?' } },
      revision,
      original: 'same\n',
      text: 'hijacked\n',
    })
  ).rejects.toThrow('root changed');
  expect(await Bun.file(join(otherCheckout, 'f.txt')).text()).toBe('same\n');

  // editableText reads clean regular UTF-8 files and rejects binary, non-UTF-8, mixed endings, symlinks, missing, and >5 MiB without reading.
  await write('clean.txt', 'hello\r\nworld\r\n');
  await write('clean-mixed.txt', 'a\r\nb\n');
  await write('clean-bin.dat', Buffer.from([0, 1, 2]));
  await write('huge.txt', '');
  await truncate(join(root, 'huge.txt'), 1024 * 1024 * 1024);
  expect(await editableText(root, 'clean.txt')).toBe('hello\r\nworld\r\n');
  expect(await editableText(root, 'clean-mixed.txt')).toBeNull();
  expect(await editableText(root, 'clean-bin.dat')).toBeNull();
  expect(await editableText(root, 'linked-file.txt')).toBeNull();
  expect(await editableText(root, 'missing.txt')).toBeNull();
  const realRead = fs.readSync;
  const readSpy = spyOn(fs, 'readSync');
  try {
    expect(await editableText(root, 'clean.txt')).toBe('hello\r\nworld\r\n');
    expect(readSpy).toHaveBeenCalled();
    readSpy.mockClear();
    expect(await editableText(root, 'huge.txt')).toBeNull();
    expect(readSpy).not.toHaveBeenCalled();

    // Concurrent file growth past maxPatch stops reading at maxPatch + 1 bytes and returns null.
    const growingPath = join(root, 'growing.txt');
    await write('growing.txt', '0123456789');
    readSpy.mockImplementationOnce(
      (
        fd,
        buffer,
        offset?: number | fs.ReadOptions,
        length?: number,
        position?: fs.ReadPosition | null
      ) => {
        fs.truncateSync(growingPath, 1024 * 1024 * 1024);
        return typeof offset === 'number'
          ? realRead(fd, buffer, offset, length ?? 0, position ?? null)
          : realRead(fd, buffer, offset);
      }
    );
    try {
      expect(await editableText(root, 'growing.txt')).toBeNull();
      const totalRead = readSpy.mock.results.reduce(
        (sum, r) => sum + (typeof r.value === 'number' ? r.value : 0),
        0
      );
      expect(totalRead).toBeLessThanOrEqual(5 * 1024 * 1024 + 1);
    } finally {
      await unlink(growingPath);
    }
  } finally {
    readSpy.mockRestore();
    await unlink(join(root, 'huge.txt'));
  }

  // Unreadable working copy still loads a valid staged diff with a disabled Edit reason, while editableText returns null and Save fails explicitly.
  await write('locked.ts', 'staged v1\n');
  await command('add', 'locked.ts');
  await chmod(join(root, 'locked.ts'), 0o000);
  try {
    const lockedTarget = {
      root,
      side: 'staged' as const,
      file: { path: 'locked.ts', code: 'A' },
    };
    const lockedPatch = await patch(lockedTarget);
    expect(lockedPatch.raw).toContain('+staged v1');
    expect(lockedPatch.edit).toEqual({ reason: 'File on disk cannot be read.' });
    expect(await editableText(root, 'locked.ts')).toBeNull();
    await expect(
      saveFile({
        kind: 'save',
        target: { root, side: 'changes', file: { path: 'locked.ts', code: 'M' } },
        revision,
        original: 'staged v1\n',
        text: 'nope\n',
      })
    ).rejects.toThrow();
  } finally {
    await chmod(join(root, 'locked.ts'), 0o644);
  }

  // Replacing an ancestor directory with a regular file keeps staged patches readable without ENOTDIR.
  await mkdir(join(root, 'outer/inner'), { recursive: true });
  await write('outer/inner/file.txt', 'foo\n');
  await write('outer/other.txt', 'foo\n');
  await command('add', 'outer/inner/file.txt', 'outer/other.txt');
  await command('commit', '-qm', 'nested base');
  await write('outer/inner/file.txt', 'bar\n');
  await write('outer/other.txt', 'bar\n');
  await command('add', 'outer/inner/file.txt', 'outer/other.txt');
  await rm(join(root, 'outer'), { recursive: true, force: true });
  await write('outer', 'now a file\n');
  for (const nestedPath of ['outer/other.txt', 'outer/inner/file.txt']) {
    const nestedTarget = {
      root,
      side: 'staged' as const,
      file: { path: nestedPath, code: 'M' },
    };
    const nestedPatch = await patch(nestedTarget);
    expect(nestedPatch.raw).toContain('+bar');
    expect(nestedPatch.edit).toBeUndefined();
    expect(await editableText(root, nestedPath)).toBeNull();
    await expect(
      saveFile({
        kind: 'save',
        target: nestedTarget,
        revision,
        original: 'bar\n',
        text: 'baz\n',
      })
    ).rejects.toThrow('symbolic link or non-regular file');
  }
});

test('Case-only rename of a registered root keeps patch, editableText, Save, and Discard working on case-insensitive volumes', async () => {
  const upperRoot = join(temp, 'CaseRepo');
  const lowerRoot = join(temp, 'caserepo');
  await git(temp, ['init', '-q', '-b', 'main', upperRoot]);
  await Bun.write(join(upperRoot, 'note.txt'), 'before\n');
  await git(upperRoot, ['add', 'note.txt']);
  await git(upperRoot, ['commit', '-qm', 'base']);
  await Bun.write(join(upperRoot, 'note.txt'), 'edited\n');
  await Bun.write(join(upperRoot, 'extra.txt'), 'untracked\n');
  fs.renameSync(upperRoot, lowerRoot);

  // On case-sensitive volumes the old spelling no longer resolves to the renamed directory.
  if (!fs.lstatSync(upperRoot, { throwIfNoEntry: false })) {
    await expect(status(upperRoot)).rejects.toThrow('No Git working tree');
    return;
  }

  const caseStatus = await status(upperRoot);
  const caseTarget = {
    root: upperRoot,
    side: 'changes' as const,
    file: { path: 'note.txt', code: 'M' },
  };
  expect((await patch(caseTarget)).edit).toEqual({});
  expect(await editableText(upperRoot, 'note.txt')).toBe('edited\n');
  expect(
    await saveFile({
      kind: 'save',
      target: caseTarget,
      revision: caseStatus,
      original: 'edited\n',
      text: 'after\n',
    })
  ).toBeUndefined();
  expect(await Bun.file(join(lowerRoot, 'note.txt')).text()).toBe('after\n');

  const trashed: string[] = [];
  const allow: Confirm = () => Promise.resolve(true);
  await discard(
    {
      kind: 'discard',
      target: { root: upperRoot, side: 'changes', file: { path: 'extra.txt', code: '?' } },
      revision: await status(upperRoot),
    },
    allow,
    file => {
      trashed.push(file);
      return true;
    }
  );
  expect(trashed).toEqual([join(upperRoot, 'extra.txt')]);
  await unlink(join(lowerRoot, 'extra.txt'));

  const singleStatus = await status(upperRoot);
  await discard(
    {
      kind: 'discard',
      target: { root: upperRoot, side: 'changes', file: singleStatus.changes[0]! },
      revision: singleStatus,
    },
    allow,
    () => false
  );
  expect(await Bun.file(join(lowerRoot, 'note.txt')).text()).toBe('before\n');

  await Bun.write(join(lowerRoot, 'note.txt'), 'bulk\n');
  const bulkStatus = await status(upperRoot);
  await discard(
    { kind: 'discardTracked', root: upperRoot, revision: bulkStatus, files: bulkStatus.changes },
    allow,
    () => false
  );
  expect(await Bun.file(join(lowerRoot, 'note.txt')).text()).toBe('before\n');
});
