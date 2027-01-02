import * as fs from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import type { Change, Revision, Status } from './model';

const inherited = [
  'DIR',
  'WORK_TREE',
  'INDEX_FILE',
  'COMMON_DIR',
  'OBJECT_DIRECTORY',
  'ALTERNATE_OBJECT_DIRECTORIES',
  'PREFIX',
  'SUPER_PREFIX',
  'NAMESPACE',
  'ASKPASS',
  'LITERAL_PATHSPECS',
  'GLOB_PATHSPECS',
  'NOGLOB_PATHSPECS',
  'ICASE_PATHSPECS',
];
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export const maxPatch = 5 * 1024 * 1024;

export async function run(
  root: string,
  args: string[],
  options: {
    input?: string | undefined;
    allowOne?: boolean;
    maxBytes?: number;
    locale?: string;
  } = {}
) {
  const env = { ...process.env };
  for (const key of inherited) delete env['GIT_' + key];
  delete env['SSH_ASKPASS'];
  const child = Bun.spawn(['git', ...args], {
    cwd: root,
    env: {
      ...env,
      GIT_TERMINAL_PROMPT: '0',
      SSH_ASKPASS_REQUIRE: 'never',
      GCM_INTERACTIVE: 'never',
      LC_ALL: options.locale ?? 'C',
    },
    stdin: options.input === undefined ? 'ignore' : Buffer.from(options.input),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const error = new Response(child.stderr).text();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of child.stdout) {
    size += chunk.byteLength;
    if (options.maxBytes !== undefined && size > options.maxBytes) {
      child.kill();
      await Promise.all([child.exited, error]);
      return;
    }
    chunks.push(chunk);
  }
  const [code, err] = await Promise.all([child.exited, error]);
  const bytes = Buffer.concat(chunks, size);
  if (code !== 0 && !(options.allowOne && code === 1))
    throw new Error(err.trim() || bytes.toString().trim() || 'Git exited with code ' + code);
  return bytes;
}

export async function git(root: string, args: string[], input?: string) {
  return decodeGit((await run(root, args, { input }))!);
}

export function literalPath(path: string) {
  return ':(literal)' + path;
}

export function decodeGit(result: Uint8Array) {
  try {
    return utf8.decode(result);
  } catch {
    throw new Error(
      'Git returned a non-UTF-8 name or value. Check this repository in the terminal.'
    );
  }
}

export async function configValues(root: string, key: string) {
  const raw = await run(root, ['config', '--get-all', '-z', '--', key], { allowOne: true });
  return raw!.toString().split('\0').slice(0, -1);
}

export function checkPath(path: string) {
  if (path.endsWith('/')) throw new Error('Open the nested Git repository separately.');
  if (path.includes('\0') || path.split('/').some(part => !part || part === '.' || part === '..'))
    throw new Error('Invalid Git path');
}

export function directoryStatus(path: string): 'ok' | 'missing' | 'blocked' {
  for (let dir = path; dir !== dirname(dir); dir = dirname(dir)) {
    let info: fs.Stats | undefined;
    try {
      info = fs.lstatSync(dir, { throwIfNoEntry: false });
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      if (code === 'ENOTDIR') return 'blocked';
      throw error;
    }
    if (!info) return 'missing';
    if (!info.isDirectory()) return 'blocked';
  }
  return 'ok';
}

export function checkDirectory(path: string) {
  if (directoryStatus(path) !== 'ok')
    throw new Error('Choose an existing folder without symbolic links.');
}

export type WorkingFileLimit = { exact: number } | { max: number } | null;

function readBounded(fd: number, limit: number) {
  const chunks: Buffer[] = [];
  let total = 0;
  while (total <= limit) {
    const chunk = Buffer.allocUnsafe(Math.min(65536, limit + 1 - total));
    const n = fs.readSync(fd, chunk, 0, chunk.length, null);
    if (n === 0) return Buffer.concat(chunks, total);
    chunks.push(n === chunk.length ? chunk : chunk.subarray(0, n));
    total += n;
  }
}

/** Reads a regular working-tree file without following symlinks. Pass null to check without reading. */
export function readWorkingFile(root: string, path: string, limit: WorkingFileLimit) {
  checkPath(path);
  const base = resolve(root);
  const file = resolve(base, path);
  if (file !== join(base, path)) throw new Error('Invalid Git path');
  const parentStatus = directoryStatus(dirname(file));
  if (parentStatus !== 'ok') return { kind: parentStatus } as const;
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return { kind: 'missing' } as const;
  if (!stat.isFile()) return { kind: 'blocked' } as const;
  if (limit === null) return { kind: 'ok' } as const;
  if ('exact' in limit ? stat.size !== limit.exact : stat.size > limit.max)
    return { kind: 'mismatch' } as const;
  let fd: number;
  try {
    fd = fs.openSync(
      file,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
    );
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'missing' } as const;
    if (code === 'ELOOP') return { kind: 'blocked' } as const;
    throw error;
  }
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile()) return { kind: 'blocked' } as const;
    if ('exact' in limit ? info.size !== limit.exact : info.size > limit.max)
      return { kind: 'mismatch' } as const;
    const cap = 'exact' in limit ? limit.exact : limit.max;
    const bytes = readBounded(fd, cap);
    if (!bytes || ('exact' in limit && bytes.length !== limit.exact))
      return { kind: 'mismatch' } as const;
    return { kind: 'file', file, bytes } as const;
  } finally {
    fs.closeSync(fd);
  }
}

export async function checkRoot(root: string) {
  const base = resolve(root);
  const top = (await git(root, ['rev-parse', '--show-toplevel'])).replace(/\n$/u, '');
  if (!top || directoryStatus(base) !== 'ok' || fs.realpathSync(top) !== fs.realpathSync(base))
    throw new Error('The repository root changed. Remove it from the list, then add it again.');
}

export async function reviewed(root: string, revision: Revision, checkUpstream = false) {
  await checkRoot(root);
  const s = await status(root);
  if (s.head !== revision.head || s.branch !== revision.branch)
    throw new Error('Repository revision changed. Review the current branch.');
  if (checkUpstream && s.upstream !== revision.upstream)
    throw new Error('The upstream changed. Review the current branch.');
  return s;
}

export async function status(root: string): Promise<Status> {
  // Avoid falling back to an enclosing checkout when a folder loses its .git.
  if (!fs.lstatSync(join(root, '.git'), { throwIfNoEntry: false }))
    throw new Error('No Git working tree at ' + root);
  const raw = await git(root, [
    '--no-optional-locks',
    '--no-lazy-fetch',
    'status',
    '--porcelain=v2',
    '--branch',
    '-z',
    '-uall',
    '--renames',
  ]);
  const s: Status = { branch: '', head: '', staged: [], changes: [] };
  const records = raw.split('\0');
  for (let i = 0; i < records.length; i++) {
    const row = records[i];
    if (!row || row.startsWith('! ')) continue;
    if (row.startsWith('# ')) {
      const [, key, value, behind] = row.split(' ');
      if (!key || value === undefined) continue;
      switch (key) {
        case 'branch.oid':
          s.head = value;
          break;
        case 'branch.head':
          s.branch = value;
          break;
        case 'branch.upstream':
          s.upstream = value;
          break;
        case 'branch.ab':
          s.ahead = Number(value);
          s.behind = -Number(behind);
          break;
      }
      continue;
    }
    if (row.startsWith('? ')) {
      s.changes.push({ path: row.slice(2), code: '?' });
      continue;
    }
    // Porcelain v2 puts a fixed number of fields before the verbatim path.
    const count = row[0] === '1' ? 8 : row[0] === '2' ? 9 : row[0] === 'u' ? 10 : 0;
    const fields = row.split(' ', count);
    const [tag, xy, sub] = fields;
    const path = row.slice(fields.join(' ').length + 1);
    if (!count || !path || !sub || xy?.length !== 2 || fields.length !== count)
      throw new Error('Invalid git status record');
    const file: Change = { path, code: xy };
    if (sub.startsWith('S')) file.submodule = true;
    if (tag === 'u') {
      s.changes.push({ ...file, conflict: true });
      continue;
    }
    const oldPath = tag === '2' ? records[++i] : undefined;
    if (tag === '2' && !oldPath) throw new Error('Missing source of rename');
    const indexCode = xy.charAt(0);
    const worktreeCode = xy.charAt(1);
    const index = fields[4] + ':' + fields[7];
    if (indexCode !== '.') {
      const staged = { ...file, code: indexCode, index };
      if (oldPath && 'RC'.includes(staged.code)) staged.oldPath = oldPath;
      s.staged.push(staged);
    }
    if (worktreeCode !== '.') {
      const change = { ...file, code: worktreeCode, index };
      if (oldPath && 'RC'.includes(change.code)) change.oldPath = oldPath;
      if (file.submodule && sub[1] !== 'C' && worktreeCode === 'M') change.dirtyOnly = true;
      s.changes.push(change);
    }
  }
  if (!s.branch || !s.head) throw new Error('Missing branch information in git status');
  if (s.branch === '(detached)') {
    const ref = await run(root, ['symbolic-ref', '-q', 'HEAD'], { allowOne: true });
    if (!ref || ref.length === 0) s.branch = null;
    else if (ref.toString() !== 'refs/heads/(detached)\n')
      throw new Error('The current branch changed.');
  }
  return s;
}
