import { afterEach, expect, spyOn, test } from 'bun:test';
import { mkdtemp, readlink, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { discard } from '../src/discard';
import { git, status } from '../src/git';
import type { Discard } from '../src/model';
import { open, revealFile } from '../src/open';
import { diffFontSize } from '../src/sizing';
import { loadWorkspace, saveWorkspace } from '../src/workspace';

const dirs: string[] = [];
async function temp() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'gitidk-')));
  dirs.push(root);
  return root;
}
afterEach(async () => {
  for (const root of dirs.splice(0)) await rm(root, { recursive: true, force: true });
});

test('Open preserves literal paths, clears Electron Node mode and checks Terminal folders and handler', async () => {
  const parent = await temp();
  const root = join(parent, 'repo');
  const path = "src/ui's $(echo hello)";
  const file = path + '/file';
  await Bun.write(join(root, file), 'text');
  await symlink('..', join(root, 'link'));
  const launches: string[][] = [];
  const original = process.env['ELECTRON_RUN_AS_NODE'];
  let handler = '/Applications/My Terminal.app';
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The spy implements only the pipe and exit fields used by open.
  const spawn = spyOn(Bun, 'spawn').mockImplementation(((
    args: string[],
    options: { env?: NodeJS.ProcessEnv }
  ) => {
    const lookup = args[0] === '/usr/bin/osascript';
    if (!lookup) {
      const env = options.env ?? process.env;
      expect(env['ELECTRON_RUN_AS_NODE']).toBeUndefined();
      expect(env['PATH']).toBe(process.env['PATH']);
      launches.push(args);
    }
    return {
      stdout: new Response(lookup ? handler + '\n' : '').body,
      stderr: new Response('').body,
      exited: Promise.resolve(0),
    };
  }) as typeof Bun.spawn);
  try {
    process.env['ELECTRON_RUN_AS_NODE'] = '1';
    const app = 'Terminal';
    await open({ root, app });
    await open({ root, path, app });
    await open({ root, app, group: true });
    // @ts-expect-error IPC callers can send a string instead of the literal true.
    await expect(open({ root, app, group: 'true' })).rejects.toThrow('Invalid parent folder');
    await open({ root, app: 'Rex', group: true });
    await expect(open({ root, app: 'Rex', path: file })).rejects.toThrow();
    await open({ root, path: file, app: 'Finder' });
    await open({ root, path: file, app: 'Zed' });
    await open({ root, path: file, app: 'VS Code' });
    const settings = join(root, '-test settings.json');
    expect(await revealFile(join(root, 'missing', 'settings.json'))).toBe(false);
    expect(await revealFile(settings)).toBe(false);
    expect(await Bun.file(settings).exists()).toBe(false);
    await Bun.write(settings, 'invalid JSON');
    expect(await revealFile(settings)).toBe(true);
    expect(await revealFile(root + '/.')).toBe(true);
    expect(await revealFile(root + '/..')).toBe(true);
    expect(await revealFile(relative(process.cwd(), root) + '/link/repo/-test settings.json')).toBe(
      true
    );
    expect(await Bun.file(settings).text()).toBe('invalid JSON');
    expect(process.env['ELECTRON_RUN_AS_NODE']).toBe('1');
    for (const invalid of ['..', parent, 'missing', file, 'link', 'link/repo']) {
      await expect(open({ root, app, path: invalid })).rejects.toThrow();
    }
    handler = '';
    await expect(open({ root, app })).rejects.toThrow('No default terminal');
    const terminal = ['/usr/bin/open', '-a', '/Applications/My Terminal.app'];
    expect(launches).toEqual([
      [...terminal, root],
      [...terminal, join(root, path)],
      [...terminal, parent],
      ['/usr/bin/open', '-b', 'com.superlogical.rex', parent],
      ['/usr/bin/open', '-R', join(root, file)],
      ['/usr/bin/open', '-b', 'dev.zed.Zed', join(root, file)],
      ['/usr/bin/open', '-b', 'com.microsoft.VSCode', join(root, file)],
      ['/usr/bin/open', '-R', settings],
      ['/usr/bin/open', '-R', root],
      ['/usr/bin/open', '-R', parent],
      ['/usr/bin/open', '-R', settings],
    ]);
  } finally {
    spawn.mockRestore();
    if (original === undefined) delete process.env['ELECTRON_RUN_AS_NODE'];
    else process.env['ELECTRON_RUN_AS_NODE'] = original;
  }
});

test('Read existing settings and protect unreadable settings or a dangling link', async () => {
  const root = await temp();
  const path = join(root, 'settings.json');
  const initial = await loadWorkspace(path);
  expect(initial.view).toEqual({
    group_by_parent: true,
    hide_clean_repos: false,
    collapse_unchanged: false,
    file_tree: true,
    wrap_lines: false,
    split_diff: false,
  });
  const settings = { repos: [root], view: { ...initial.view, group_by_parent: false }, width: 380 };
  await saveWorkspace(settings, path);
  expect(await loadWorkspace(path)).toEqual(settings);
  for (const content of [
    '{',
    JSON.stringify([root]),
    JSON.stringify({ repos: [root] }),
    JSON.stringify({ repos: [root], view: { collapse_unchanged: true } }),
    JSON.stringify({ repos: [root], view: { ...initial.view, split_diff: 'false' } }),
    JSON.stringify({ repos: ['relative'], view: initial.view }),
  ]) {
    await Bun.write(path, content);
    const invalid = await loadWorkspace(path);
    expect(invalid.error).toBeTruthy();
    await expect(saveWorkspace(invalid, path)).rejects.toThrow();
    expect(await Bun.file(path).text()).toBe(content);
  }
  const link = join(root, 'link');
  await symlink('missing', link);
  expect((await loadWorkspace(link)).error).toBeTruthy();
  expect(await readlink(link)).toBe('missing');
});

test('Invalid UTF-8 in a path makes settings read-only', async () => {
  const root = await temp();
  const file = join(root, 'settings.json');
  const { view } = await loadWorkspace(file);
  const bytes = Buffer.from(JSON.stringify({ repos: ['/repo'], view }));
  bytes[bytes.indexOf('/repo') + 1] = 0xff;
  await Bun.write(file, bytes);
  const workspace = await loadWorkspace(file);
  await expect(saveWorkspace(workspace, file)).rejects.toThrow('read-only');
  expect(await Bun.file(file).bytes()).toEqual(new Uint8Array(bytes));
});

test('Wrap and split settings persist independently of diff context', async () => {
  const root = await temp();
  const path = join(root, 'settings.json');
  const initial = await loadWorkspace(path);
  const settings = { repos: [root], view: { ...initial.view, collapse_unchanged: true } };
  for (const [wrap_lines, split_diff] of [
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ] as const) {
    const expected = { ...settings, view: { ...settings.view, wrap_lines, split_diff } };
    await saveWorkspace(structuredClone(expected), path);
    expect(await loadWorkspace(path)).toEqual(expected);
  }
});

test('Diff font size survives a restart and stays separate from view flags and sidebar width', async () => {
  const root = await temp();
  const file = join(root, 'settings.json');
  const initial = await loadWorkspace(file);
  const seeded = { repos: [root], width: 365, view: { ...initial.view, split_diff: true } };
  await Bun.write(file, JSON.stringify(seeded));
  const settings = await loadWorkspace(file);
  expect(diffFontSize(settings.fontSize)).toBe(12.5);
  const larger = diffFontSize(settings.fontSize, 'zoomIn');
  expect(larger).toBe(13.5);
  await saveWorkspace({ ...settings, fontSize: larger }, file);
  expect(await loadWorkspace(file)).toEqual({ ...settings, fontSize: 13.5 });
  expect(diffFontSize(24.5, 'zoomIn')).toBe(24.5);
  expect(diffFontSize(10.5, 'zoomOut')).toBe(10.5);
  expect(diffFontSize(17.5, 'zoomOut')).toBe(16.5);
  expect(diffFontSize(23.5, 'resetZoom')).toBe(12.5);
  await Bun.write(file, JSON.stringify({ ...settings, fontSize: 999 }));
  expect((await loadWorkspace(file)).fontSize).toBe(24.5);
  await Bun.write(file, JSON.stringify({ ...settings, fontSize: 'invalid' }));
  expect(diffFontSize((await loadWorkspace(file)).fontSize)).toBe(12.5);
});

test('Discard keeps the staged content and rejects a file saved during confirmation', async () => {
  const root = await temp();
  const path = 'café/page [1].txt'.normalize('NFD');
  const absolute = join(root, path);
  await git(root, ['init', '-q']);
  await git(root, ['config', 'core.precomposeUnicode', 'true']);
  await Bun.write(absolute, 'staged');
  await git(root, ['add', '--', path]);
  await Bun.write(absolute, 'working');
  const s = await status(root);
  const request: Discard = {
    kind: 'discard',
    target: { root, file: s.changes[0]!, side: 'changes' },
    revision: s,
  };
  await expect(
    discard(
      request,
      async () => {
        await Bun.write(absolute, 'edited outside');
        return true;
      },
      () => false
    )
  ).rejects.toThrow();
  expect(await Bun.file(absolute).text()).toBe('edited outside');
  await discard(
    request,
    () => true,
    () => false
  );
  expect(await Bun.file(absolute).text()).toBe('staged');
  expect(await git(root, ['show', ':' + request.target.file.path])).toBe('staged');
});
test('Delete is limited to confirmed untracked files and never falls back to unlink', async () => {
  const root = await temp();
  await git(root, ['init', '-q']);
  const path = join(root, 'notes');
  await Bun.write(path, 'draft');
  const s = await status(root);
  const request: Discard = {
    kind: 'discard',
    target: { root, file: s.changes[0]!, side: 'changes' },
    revision: s,
  };
  await discard(
    request,
    () => false,
    () => {
      throw new Error('unexpected trash');
    }
  );
  await expect(
    discard(
      request,
      () => true,
      () => false
    )
  ).rejects.toThrow('Trash');
  expect(await Bun.file(path).text()).toBe('draft');
});

test('Discard refuses both a new symlink and a deleted symlink in the index', async () => {
  const root = await temp();
  await git(root, ['init', '-q']);
  await symlink('target', join(root, 'tracked'));
  await git(root, ['add', 'tracked']);
  await rm(join(root, 'tracked'));
  await symlink('target', join(root, 'new'));
  const revision = await status(root);
  expect(revision.changes.map(file => file.path).toSorted()).toEqual(['new', 'tracked']);
  for (const file of revision.changes) {
    await expect(
      discard(
        { kind: 'discard', target: { root, file, side: 'changes' }, revision },
        () => false,
        () => false
      )
    ).rejects.toThrow('symbolic links');
  }
});

test('Changing the working tree during confirmation cancels a move to Trash', async () => {
  const root = await temp();
  const other = await temp();
  await git(root, ['init', '-q']);
  for (const dir of [root, other]) await Bun.write(join(dir, 'notes'), 'draft');
  const s = await status(root);
  await expect(
    discard(
      { kind: 'discard', target: { root, file: s.changes[0]!, side: 'changes' }, revision: s },
      async () => {
        await git(root, ['config', 'core.worktree', other]);
        return true;
      },
      () => {
        throw new Error('unexpected trash');
      }
    )
  ).rejects.toThrow('repository root changed');
});
