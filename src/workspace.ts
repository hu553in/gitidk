import { type FSWatcher, lstatSync, watch } from 'node:fs';
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import writeFileAtomic from 'write-file-atomic';

import { git } from './git';
import type { View, Workspace } from './model';
import { diffFontSize } from './sizing';

export const settingsPath =
  process.env['GITIDK_SETTINGS_PATH'] ||
  join(homedir(), 'Library/Application Support/GitIDK/settings.json');
const defaults = {
  hide_clean_repos: false,
  group_by_parent: true,
  file_tree: true,
  collapse_unchanged: false,
  wrap_lines: false,
  split_diff: false,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isView(value: unknown): value is View {
  return isRecord(value) && Object.keys(defaults).every(key => typeof value[key] === 'boolean');
}

export async function loadWorkspace(file = settingsPath): Promise<Workspace> {
  const empty = { repos: [], view: defaults };
  try {
    if (
      !(await lstat(file).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e;
      }))
    )
      return empty;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(file));
    const value: unknown = JSON.parse(text);
    if (!isRecord(value)) throw new Error('Invalid settings file');
    const { repos, view, width, fontSize } = value;
    if (
      !Array.isArray(repos) ||
      !repos.every(p => typeof p === 'string' && isAbsolute(p)) ||
      !isView(view)
    )
      throw new Error('Invalid settings file');
    return {
      repos: [...new Set<string>(repos)],
      view,
      width: typeof width === 'number' && Number.isFinite(width) ? width : undefined,
      fontSize:
        typeof fontSize === 'number' && Number.isFinite(fontSize)
          ? diffFontSize(fontSize)
          : undefined,
    };
  } catch (error) {
    return {
      ...empty,
      error: `Cannot read ${file}. Settings are read-only. ${String(error)}`,
    };
  }
}
export async function saveWorkspace(value: Workspace, file = settingsPath) {
  if (value.error) throw new Error(value.error);
  await mkdir(dirname(file), { recursive: true });
  await writeFileAtomic(file, JSON.stringify(value, null, 2) + '\n', {
    mode: 0o600,
  });
}

export async function findRoot(dir: string) {
  const top = (await git(dir, ['rev-parse', '--show-toplevel'])).replace(/\n$/u, '');
  if (!top || !isAbsolute(top)) throw new Error('Choose a Git working tree');
  return await realpath(top);
}

// Git replaces its index by rename. Observe the directory, including linked worktrees.
export function observe(root: string, notify: () => void, failed: () => void) {
  const marker = lstatSync(join(root, '.git'), { throwIfNoEntry: false });
  if (!marker) return;
  let closed = false;
  const watchers: FSWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let first = 0;
  function changed() {
    first ||= Date.now();
    clearTimeout(timer);
    timer = setTimeout(
      () => {
        first = 0;
        notify();
      },
      Date.now() - first > 700 ? 0 : 140
    );
  }
  function add(dir: string, metadata: boolean) {
    try {
      const w = watch(dir, { recursive: true }, (_, file) => {
        const name = file ?? '';
        const inside = metadata || name.startsWith('.git/');
        if (
          inside &&
          !/^(?:\.git\/)?(?:index$|HEAD$|refs\/|packed-refs$|config$|info\/exclude$|MERGE_HEAD$|rebase[-/])/u.test(
            name
          )
        )
          return;
        changed();
      });
      w.on('error', () => {
        if (!closed) failed();
      });
      watchers.push(w);
      return true;
    } catch {
      return false;
    }
  }
  if (!add(root, false)) return;
  if (!marker.isDirectory()) {
    const gitPath = async (option: string) =>
      (await git(root, ['rev-parse', '--path-format=absolute', option])).replace(/\n$/u, '');
    async function watchMetadata() {
      const paths = await Promise.all([gitPath('--git-dir'), gitPath('--git-common-dir')]);
      if (closed) return;
      for (const dir of new Set(paths)) {
        if (isAbsolute(dir) && resolve(dir) !== join(root, '.git')) add(dir, true);
      }
    }
    void watchMetadata().catch(() => {});
  }
  return () => {
    closed = true;
    clearTimeout(timer);
    for (const w of watchers) w.close();
  };
}
