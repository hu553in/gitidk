import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { checkOid, history } from './history';
import { labels } from './labels';
import type { CommitResult, Confirm, Edit, PushReview, Revision, Status } from './model';
import { editRegion } from './patch';
import {
  checkPath,
  checkRoot,
  configValues,
  git,
  literalPath,
  reviewed,
  status,
} from './repository';
import { amend, undo } from './rewrite';

export { git, status } from './repository';
export { patch } from './patch';

export async function branches(root: string): Promise<string[]> {
  await checkRoot(root);
  const raw = await git(root, ['for-each-ref', '--format=%(refname:strip=2)', 'refs/heads/']);
  return raw.split('\n').filter(Boolean);
}

export async function commitHash(root: string, short: boolean) {
  await checkRoot(root);
  return (await git(root, ['rev-parse', short ? '--short' : '--verify', 'HEAD'])).trim();
}

export async function branchChoices(root: string) {
  const names = await branches(root);
  const previous = await git(root, [
    'rev-parse',
    '--verify',
    '--quiet',
    '--symbolic-full-name',
    '@{-1}',
  ]).catch(() => '');
  const name = previous.replace(/\n$/u, '').replace(/^refs\/heads\//u, '');
  if (
    !previous.startsWith('refs/heads/') ||
    !names.includes(name) ||
    name === (await git(root, ['branch', '--show-current'])).replace(/\n$/u, '')
  )
    return { names };
  return { names: [name, ...names.filter(branch => branch !== name)], previous: name };
}

async function editFiles(action: Extract<Edit, { kind: 'files' }>, s: Status) {
  const { root, side, files } = action;
  const stage = side === 'changes';
  if (stage && (action.all || files.length > 1) && files.some(f => f.conflict))
    throw new Error('Resolve conflicts and stage each resolved file separately.');
  const live = new Map(s[side].map(f => [f.path, f]));
  const names = new Set(
    [...s.staged, ...s.changes].flatMap(f => (f.oldPath ? [f.oldPath, f.path] : [f.path]))
  );
  const parents = new Set<string>();
  for (const name of names) {
    for (let i = name.indexOf('/'); i >= 0; i = name.indexOf('/', i + 1))
      parents.add(name.slice(0, i));
  }
  const paths = new Set<string>();
  for (const file of files) {
    const { path, oldPath } = file;
    checkPath(path);
    const change = live.get(path);
    if (!isDeepStrictEqual(file, change))
      throw new Error('File changed. Review the updated diff before retrying.');
    if (stage && file.dirtyOnly) continue;
    if (!file.submodule && lstatSync(join(root, path), { throwIfNoEntry: false })?.isDirectory())
      throw new Error(path + ' is a directory. Refusing recursive operation.');
    paths.add(path);
    if (oldPath && file.code === 'R') {
      checkPath(oldPath);
      if (
        (stage && lstatSync(join(root, oldPath), { throwIfNoEntry: false })) ||
        s.changes.some(f => f.path === oldPath) ||
        live.has(oldPath)
      )
        throw new Error('Cannot update rename. The old path is occupied.');
      paths.add(oldPath);
    }
  }
  for (const path of paths) {
    if (parents.has(path)) throw new Error(path + ' intersects another change.');
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
      if (names.has(path.slice(0, i))) throw new Error(path + ' intersects another change.');
    }
  }
  if (paths.size === 0) throw new Error('Submodule contains only uncommitted changes.');
  if (stage && files[0]?.conflict)
    await git(root, [
      'diff',
      '--check',
      '--no-ext-diff',
      '--no-textconv',
      '--',
      literalPath(files[0].path),
    ]);
  const command = stage ? ['add'] : ['reset', '-q'];
  await git(
    root,
    [...command, '--pathspec-from-file=-', '--pathspec-file-nul'],
    [...paths].map(literalPath).join('\0') + '\0'
  );
}

async function commit(action: Extract<Edit, { kind: 'commit' }>, s: Status): Promise<CommitResult> {
  const { root, files, message } = action;
  if (!message.trim()) throw new Error('Commit message cannot be empty.');
  if (files.length === 0 || !isDeepStrictEqual(files, s.staged))
    throw new Error('Staged content changed. Review the index again.');
  if (s.changes.some(f => f.conflict)) throw new Error('Resolve conflicts before committing.');
  const expectedTree = (await git(root, ['write-tree'])).trim();
  await git(root, ['-c', 'i18n.commitEncoding=UTF-8', 'commit', '-F', '-'], message);
  try {
    const after = await status(root);
    const [tree, parent] = (await git(root, ['show', '-s', '--format=%T %P', after.head]))
      .trim()
      .split(' ');
    if (
      tree !== expectedTree ||
      (parent ?? '(initial)') !== s.head ||
      after.head === s.head ||
      after.branch !== s.branch ||
      after.staged.length > 0
    ) {
      return {
        head: after.head,
        warning:
          'Committed locally. The commit tree, branch or index changed. Review before pushing.',
      };
    }
    return { head: after.head };
  } catch {
    return {
      head: '',
      warning: 'Committed locally. Could not verify the new commit. Review before pushing.',
    };
  }
}

async function pull(root: string, s: Status) {
  if (s.branch === null) throw new Error('Cannot pull from a detached HEAD.');
  if (!s.upstream) throw new Error(labels.noUpstream + '.');
  if (s.branch.includes('='))
    throw new Error("Cannot pull a branch name containing '=' safely. Pull from the terminal.");
  const key = `branch.${s.branch}.mergeOptions`;
  if ((await configValues(root, key)).some(Boolean))
    throw new Error('Cannot preserve ' + key + '. Pull from the terminal.');
  await git(root, [
    '-c',
    key + '=--no-overwrite-ignore',
    'pull',
    '--ff-only',
    '--no-rebase',
    '--no-squash',
    '--no-autostash',
    '--no-recurse-submodules',
  ]);
}

async function changeBranch(action: Extract<Edit, { kind: 'switch' | 'branch' }>) {
  const { root, branch } = action;
  if (
    !branch ||
    branch.startsWith('-') ||
    branch === '@' ||
    branch === 'HEAD' ||
    branch.includes('\0') ||
    branch.includes('@{')
  )
    throw new Error('Invalid branch name.');
  if (action.kind === 'branch') {
    checkOid(action.oid);
    if ((await configValues(root, 'branch.' + branch + '.merge')).length > 0)
      throw new Error('That name already has upstream settings. Choose another branch name.');
    await git(root, [
      '--no-lazy-fetch',
      'branch',
      '--no-track',
      '--no-recurse-submodules',
      '--',
      branch,
      action.oid + '^{commit}',
    ]);
    return;
  }
  const args = ['switch', '--no-overwrite-ignore', '--no-recurse-submodules', '--no-guess'];
  await git(root, action.create ? [...args, '-c', branch] : [...args, '--', branch]);
}

export async function edit(
  action: Edit,
  onTransfer?: () => void,
  confirm: Confirm = () => false
): Promise<CommitResult | undefined> {
  if (action.kind === 'files' && action.files.length === 0) return;
  if (action.kind === 'push') {
    onTransfer?.();
    await push(action.root, action.revision);
    return;
  }
  const root = action.kind === 'region' ? action.target.root : action.root;
  const checkUpstream =
    action.kind === 'pull' ||
    action.kind === 'forcePush' ||
    (action.kind === 'commit' && action.push);
  const s = await reviewed(root, action.revision, checkUpstream);
  switch (action.kind) {
    case 'undo':
      return await undo(root, s, confirm);
    case 'amend':
      return await amend(action, s);
    case 'forcePush':
      await forcePush(root, s, action.lease, onTransfer);
      return;
    case 'files':
      await editFiles(action, s);
      return;
    case 'commit': {
      const plan = action.push ? await preparePush(root, s) : undefined;
      const result = await commit(action, s);
      if (!plan || result.warning) return result;
      try {
        onTransfer?.();
        await push(root, { ...action.revision, head: result.head }, plan);
        return result;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return {
          ...result,
          pushFailed: true,
          warning: 'Committed locally. Push failed. ' + reason,
        };
      }
    }
    case 'fetch':
      onTransfer?.();
      await git(action.root, ['fetch', '--no-recurse-submodules']);
      return;
    case 'pull':
      await pull(action.root, s);
      return;
    case 'switch':
    case 'branch':
      await changeBranch(action);
      return;
    case 'region': {
      const { side, file } = action.target;
      const current = s[side].find(f => f.path === file.path);
      if (
        !current ||
        current.code !== 'M' ||
        current.conflict ||
        current.submodule ||
        current.oldPath
      )
        throw new Error('Diff is stale. Review the current file.');
      await editRegion({ ...action, target: { ...action.target, file: current } });
    }
  }
}

function unsupported(reason: string): never {
  throw new Error(reason + '. Push from the terminal.');
}

async function preparePush(root: string, { branch, head, upstream }: Revision) {
  if (branch === null) unsupported('Cannot push from a detached HEAD');
  if (!upstream || head === '(initial)') unsupported(labels.noUpstream);
  const ref = 'refs/heads/' + branch;
  const remotes = await configValues(root, 'branch.' + branch + '.remote');
  const remote = remotes[0];
  if (remotes.length !== 1 || !remote || remote === '.' || remote.startsWith('-'))
    unsupported('Expected a single upstream remote');
  const merges = await configValues(root, 'branch.' + branch + '.merge');
  if (merges.length !== 1 || merges[0] !== ref) unsupported(labels.upstreamMismatch);
  const urls = await git(root, ['remote', 'get-url', '--push', '--all', '--', remote]);
  if (!urls.trim() || urls.replace(/\n$/u, '').includes('\n'))
    unsupported('Expected one destination in push URLs');

  const config = (key: string) => configValues(root, key);
  async function enabled(key: string) {
    return (
      (await git(root, ['config', '--bool', '--default=false', '--get', '--', key])).trim() ===
      'true'
    );
  }
  const mode = (await config('push.default')).at(-1)?.toLowerCase();
  if (mode && !['simple', 'current', 'tracking', 'upstream'].includes(mode))
    unsupported('Unsupported push.default ' + mode);
  for (const key of ['branch.' + branch + '.pushRemote', 'remote.pushDefault']) {
    // oxlint-disable-next-line no-await-in-loop -- Stop at the first push setting that overrides the upstream.
    if (((await config(key)).at(-1) ?? remote) !== remote)
      unsupported(key + ' differs from upstream');
  }
  if ((await config('remote.' + remote + '.push')).length > 0)
    unsupported('Remote has a custom push refspec');
  if (await enabled('remote.' + remote + '.mirror')) unsupported('Remote is a mirror');
  const recurse = (await config('push.recurseSubmodules')).at(-1);
  if (recurse === 'only') unsupported('push.recurseSubmodules=only');
  const check =
    recurse === undefined
      ? await enabled('submodule.recurse')
      : recurse === 'check' || recurse === 'on-demand';
  const [up, dest] = (
    await git(root, ['rev-parse', '--symbolic-full-name', '@{upstream}', '@{push}'])
  ).split('\n');
  if (!up || up !== dest) unsupported('Push destination differs from upstream');
  return { remote, ref, urls, check, up };
}

async function prepareLease(root: string, revision: Revision) {
  if ((await git(root, ['rev-parse', '--is-shallow-repository'])).trim() === 'true')
    throw new Error(
      'Cannot review all incoming commits in a shallow clone. Fetch the full history first.'
    );
  const plan = await preparePush(root, revision);
  const fetchUrl = await git(root, ['remote', 'get-url', '--all', '--', plan.remote]).catch(
    () => ''
  );
  if (
    plan.up !== 'refs/remotes/' + plan.remote + '/' + revision.branch ||
    fetchUrl !== plan.urls ||
    /[:@\s]/u.test(plan.remote)
  )
    unsupported('Expected a matching fetch and push destination');
  const receivePack = await configValues(root, 'remote.' + plan.remote + '.receivepack');
  const snapshot = await history(root, revision);
  if (!snapshot.upstream || !snapshot.upstream.behind)
    throw new Error('No known upstream commits to replace. Use Push or Fetch.');
  const { upstream } = snapshot;
  const lease = Bun.SHA256.hash(
    JSON.stringify([root, plan, receivePack, upstream.oid, snapshot.head]),
    'hex'
  );
  return { ...plan, head: snapshot.head, upstream, lease };
}

export async function reviewPush(root: string, revision: Revision): Promise<PushReview> {
  const { head, upstream, lease, remote, ref } = await prepareLease(root, revision);
  return { head, upstream, lease, remote, ref };
}

function pushCommit(
  root: string,
  head: string,
  plan: Awaited<ReturnType<typeof preparePush>>,
  lease?: string
) {
  return git(root, [
    'push',
    '--porcelain',
    '--no-follow-tags',
    plan.check ? '--recurse-submodules=check' : '--no-recurse-submodules',
    ...(lease ? ['--force-with-lease=' + plan.ref + ':' + lease] : []),
    '--',
    plan.remote,
    head + '^{commit}:' + plan.ref,
  ]);
}

async function forcePush(root: string, s: Status, key: string, onTransfer?: () => void) {
  const plan = await prepareLease(root, s);
  if (key !== plan.lease)
    throw new Error('Destination or upstream changed. Review before pushing.');
  onTransfer?.();
  const result = await pushCommit(root, plan.head, plan, plan.upstream.oid).catch(
    (error: Error) => {
      const reason = error.message.replaceAll(plan.urls.replace(/\n$/u, ''), () => plan.remote);
      throw new Error(
        'Force push failed. ' +
          reason +
          '\nIf the remote branch changed, use Fetch and review it again.'
      );
    }
  );
  if (!result.includes('\n+\t'))
    throw new Error('The remote branch changed. Fetch and review its history.');
}

export async function push(
  root: string,
  revision: Revision,
  expected?: Awaited<ReturnType<typeof preparePush>>
) {
  const current = await reviewed(root, revision, true);
  const plan = await preparePush(root, current);
  if (expected && !isDeepStrictEqual(plan, expected))
    throw new Error('Push settings changed. Review the destination before pushing.');
  await pushCommit(root, current.head, plan);
}
