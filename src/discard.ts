import { lstat, realpath, stat } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { labels, singleLineLabel } from './labels';
import { type Change, type Confirm, type Discard, trackedDiscardCandidate } from './model';
import { checkPath, git, reviewed } from './repository';

const stale = () => new Error('File or index changed. Review the updated diff before discarding.');

async function fileState(root: string, file: Change, device: number) {
  const name = file.path;
  checkPath(name);
  const path = resolve(root, name);
  if (path !== root + '/' + name) throw stale();
  let parent = dirname(path);
  while (true) {
    try {
      if (
        !(await lstat(parent)).isDirectory() ||
        (await realpath(parent)).normalize() !== parent.normalize()
      ) {
        if (file.code === 'D') return;
        throw stale();
      }
      break;
    } catch (e) {
      if (!(e instanceof Error && 'code' in e)) throw e;
      if (e.code === 'ENOTDIR' && file.code === 'D') return;
      if (e.code !== 'ENOENT' || parent === root) throw e;
      parent = dirname(parent);
    }
  }
  const info = await lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e;
  });
  if (file.code === 'D' && info?.isDirectory()) return;
  if (info?.isSymbolicLink())
    throw new Error('Use the terminal to discard changes to symbolic links.');
  if (!info && file.code !== 'D') throw stale();
  if (info && (!info.isFile() || file.code === 'D')) throw stale();
  if ((info ?? (await stat(parent))).dev !== device)
    throw new Error('Discard requires the file and Git directory on the same volume.');
  return [file, info?.ino, info?.size, info?.mtimeMs, info?.ctimeMs, info?.mode];
}

export async function discard(action: Discard, confirm: Confirm, trash: (file: string) => boolean) {
  const bulk = action.kind === 'discardTracked';
  const root = bulk ? action.root : action.target.root;
  const files = bulk ? action.files.filter(trackedDiscardCandidate) : [action.target.file];
  const remove = !bulk && action.target.file.code === '?';
  if (!bulk && action.target.side !== 'changes')
    throw new Error('This change cannot be discarded here.');

  async function snapshot() {
    const current = await reviewed(root, action.revision);
    const live = bulk
      ? current.changes.filter(trackedDiscardCandidate)
      : [current.changes.find(f => f.path === action.target.file.path)];
    if (!isDeepStrictEqual(live, files)) throw stale();
    const dir = (await git(root, ['rev-parse', '--absolute-git-dir'])).replace(/\n$/u, '');
    const { dev, ino } = await stat(dir);
    // Deleted intent-to-add entries look like ordinary .D records in porcelain v2.
    const added = new Set(
      files.some(f => f.code === 'D')
        ? (
            await git(root, [
              'diff',
              '--cached',
              '--no-renames',
              '--diff-filter=A',
              '--ita-visible-in-index',
              '--name-only',
              '-z',
            ])
          ).split('\0')
        : []
    );
    const staged = new Map<string, string>();
    for (const file of current.staged) {
      staged.set(file.path, file.code);
      if (file.code === 'R' && file.oldPath) staged.set(file.oldPath, 'D');
    }
    const paths: string[] = [];
    const states = [];
    for (const file of files) {
      const { path, code, index } = file;
      if (remove) {
        checkPath(path);
        if (await git(root, ['ls-files', '--stage', '-z', '--', path])) throw stale();
      } else {
        const intent =
          code === 'D' && (staged.get(path) === 'D' || (added.has(path) && !staged.has(path)));
        if (intent || !trackedDiscardCandidate(file)) {
          if (bulk) continue;
          if (index?.startsWith('120000:'))
            throw new Error('Use the terminal to discard changes to symbolic links.');
          throw new Error('This change cannot be discarded here.');
        }
      }
      const state = await fileState(root, file, dev);
      if (!state) {
        if (bulk) continue;
        throw new Error('Another file or directory blocks this path.');
      }
      states.push(state);
      paths.push(path);
    }
    return { dev, ino, paths, states };
  }
  const before = await snapshot();
  const name = before.paths[0];
  if (!name) throw new Error('No ordinary tracked files to discard.');
  const count = before.paths.length;
  const skipped =
    bulk && files.length > count
      ? ' Occupied paths and intent-to-add entries will be skipped.'
      : '';
  const target = bulk
    ? `${count} tracked file${count === 1 ? '' : 's'} in ${singleLineLabel(root)}`
    : `“${singleLineLabel(name)}” in ${singleLineLabel(basename(root))}`;
  if (
    !(await confirm(
      remove ? labels.trash : labels.discard,
      remove
        ? `Move ${target} to the Trash?`
        : `Discard unstaged changes to ${target}? This cannot be undone. Staged changes, untracked files and ignored files will be kept.` +
            skipped
    ))
  )
    return;
  if (!isDeepStrictEqual(await snapshot(), before)) throw stale();
  if (remove) {
    if (!trash(resolve(root, name))) throw new Error('Could not move file to Trash.');
  } else {
    await git(root, ['checkout-index', '--force', '--stdin', '-z'], before.paths.join('\0') + '\0');
  }
}
