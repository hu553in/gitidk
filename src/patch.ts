import { isUtf8 } from 'node:buffer';
import { lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { diffAcceptRejectHunk } from '@pierre/diffs';
import { createPatch, OMIT_HEADERS } from 'diff';

import { readImages } from './images';
import { rasterImage } from './media';
import type { Edit, Patch, Target } from './model';
import { isFullChangeDiff, locateRegions, parseSingleFileDiff } from './regions';
import {
  checkDirectory,
  checkPath,
  checkRoot,
  configValues,
  git,
  maxPatch,
  run,
} from './repository';

const args = [
  '--no-optional-locks',
  '--no-lazy-fetch',
  '-c',
  'core.quotepath=true',
  '-c',
  'diff.suppressBlankEmpty=false',
  'diff',
  '--no-ext-diff',
  '--no-textconv',
  '--no-color',
  '--src-prefix=a/',
  '--dst-prefix=b/',
  '--inter-hunk-context=0',
];
const notice = (note: string, raw = ''): Patch => ({ note, raw, partial: false });

async function readPatch(target: Target) {
  const { root, file, side } = target;
  const { path, oldPath } = file;
  if (file.conflict)
    return notice('Resolve this merge conflict in your editor, then stage the file.');
  if (file.dirtyOnly) return notice('This submodule has uncommitted changes. Open it separately.');
  if (path.endsWith('/')) return notice('Open the nested Git repository separately.');
  checkPath(path);
  if (oldPath) checkPath(oldPath);
  await checkRoot(root);
  const untracked = file.code === '?';
  const opts = side === 'staged' ? ['--cached'] : [];
  if (file.submodule) opts.push('--ignore-submodules=none', '--submodule=short');
  let paths = oldPath ? [oldPath, path] : [path];
  if (untracked) {
    checkDirectory(dirname(join(root, path)));
    const info = lstatSync(join(root, path));
    if (!info.isFile() && !info.isSymbolicLink())
      return notice('Only regular files and symbolic links can be previewed.');
    opts.push('--no-index');
    paths = ['/dev/null', path === '-' ? './-' : path];
  } else opts.push(oldPath ? '--find-renames' : '--no-renames');
  const diff = (lines: number) =>
    run(root, [...args, ...opts, '-U' + lines, '--', ...paths], {
      maxBytes: maxPatch,
      allowOne: untracked,
    });
  const full = await diff(10_000_000);
  const bytes = full ?? (untracked ? undefined : await diff(3));
  if (!bytes) return notice('Diff exceeds 5 MiB. Only whole-file actions are available.');
  const raw = bytes.toString();
  if (!raw) return notice(untracked ? 'Empty file.' : 'No textual differences.');
  const hasHunks = raw.includes('\n@@ ');
  const binary = bytes.includes(0) || raw.includes('\nBinary files ');
  if (binary || (oldPath && !hasHunks)) {
    const note = binary ? 'Binary file.' : 'File renamed without content changes.';
    if (!file.submodule && rasterImage.test(path)) {
      const images = await readImages(target, [...args, ...opts]);
      if (typeof images === 'string') return notice(images);
      if (images) return binary ? { raw: '', partial: false, images } : { ...notice(note), images };
    }
    return notice(note);
  }
  const utf8 = isUtf8(bytes);
  if (!utf8 || !full) {
    const note = utf8
      ? 'Full diff exceeds 5 MiB. Showing compact context.'
      : 'Non-UTF-8 data. Partial staging is disabled.';
    return { ...notice(note, raw), compact: !full, sourceOnly: !utf8 };
  }
  if (file.submodule) return { ...notice('Submodule commit changed.', raw), sourceOnly: true };
  if (/\n((new|deleted) file mode|index .*|old mode|new mode) 120000\n/u.test(raw))
    return { ...notice('Symbolic link.', raw), sourceOnly: true };
  if (!hasHunks) {
    if (raw.includes('\nnew file mode '))
      return { ...notice('Empty file.'), empty: 'after' as const };
    if (raw.includes('\ndeleted file mode '))
      return { ...notice('Empty file.'), empty: 'before' as const };
    return notice(raw.includes('\nold mode ') ? 'File mode changed.' : 'No textual differences.');
  }
  if (file.code !== 'M' || oldPath) return { raw, partial: false };
  if (raw.includes('\r\n\\ No newline at end of file'))
    return notice(
      'The last line ends in a carriage return. Only whole-file actions are available.',
      raw
    );
  const parsed = parseSingleFileDiff(raw);
  if (!parsed || !isFullChangeDiff(parsed))
    return notice('Only whole-file actions are available.', raw);

  const indexText = (side === 'changes' ? parsed.deletionLines : parsed.additionLines).join('');
  const index = await run(root, ['--no-lazy-fetch', 'cat-file', 'blob', ':0:' + path], {
    maxBytes: maxPatch,
  });
  if (!index?.equals(Buffer.from(indexText)))
    return notice('Index content differs. Partial staging is disabled.', raw);
  if (side === 'staged') {
    const base = await run(root, ['--no-lazy-fetch', 'cat-file', 'blob', 'HEAD:' + path], {
      maxBytes: maxPatch,
    });
    if (!base?.equals(Buffer.from(parsed.deletionLines.join(''))))
      return notice('Base content differs. Partial staging is disabled.', raw);
  }
  return { raw, partial: true, parsed, indexText };
}

export async function patch(target: Target): Promise<Patch> {
  const result = await readPatch(target);
  return 'parsed' in result ? { raw: result.raw, partial: result.partial } : result;
}

export async function editRegion({ target, region, raw }: Extract<Edit, { kind: 'region' }>) {
  const fresh = await readPatch(target);
  if (!('parsed' in fresh) || fresh.raw !== raw)
    throw new Error('Diff is stale. Review the refreshed file.');
  const { parsed, indexText } = fresh;
  const matches = locateRegions(parsed).filter(m => isDeepStrictEqual(m.region, region));
  if (matches.length !== 1 || !matches[0])
    throw new Error('The selected block was not found in this diff.');
  const { hunkIndex, changeIndex } = matches[0];
  const stage = target.side === 'changes';
  const result = diffAcceptRejectHunk(parsed, hunkIndex, {
    type: stage ? 'accept' : 'reject',
    changeIndex,
  });
  const next = (stage ? result.deletionLines : result.additionLines).join('');
  if (indexText === next) throw new Error('No changes to apply.');
  const header = raw.match(/^--- .*\n\+\+\+ .*\n/mu)?.[0];
  if (!header) throw new Error('Missing file header.');
  const hunk = createPatch(target.file.path, indexText, next, '', '', {
    context: Infinity,
    headerOptions: OMIT_HEADERS,
  });
  const whitespace = (await configValues(target.root, 'apply.whitespace')).at(-1);
  const opts = whitespace === 'fix' || whitespace === 'strip' ? ['--whitespace=error'] : [];
  await git(target.root, ['apply', '--cached', ...opts, '-'], header + hunk);
}
