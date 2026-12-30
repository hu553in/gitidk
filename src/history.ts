import type {
  Change,
  CommitDetails,
  CommitSummary,
  History,
  HistoryFilter,
  HistoryPage,
  Revision,
} from './model';
import { checkRoot, decodeGit, git, reviewed, run } from './repository';

const local = ['--no-lazy-fetch', '--no-replace-objects'];
const plain = [
  '--encoding=UTF-8',
  '--no-show-signature',
  '--no-color',
  '--no-notes',
  '--no-decorate',
  '--no-patch',
];

export function checkOid(value: string) {
  if (typeof value !== 'string' || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u.test(value))
    throw new Error('Expected a complete commit ID.');
}

export async function history(root: string, revision: Revision): Promise<History> {
  const { head, branch, upstream } = await reviewed(root, revision, true);
  if (branch === null || !upstream || head === '(initial)') return { head };
  const id = await git(root, [
    ...local,
    'rev-parse',
    '--verify',
    '--quiet',
    '--end-of-options',
    branch + '@{upstream}^{commit}',
  ]).catch(() => '');
  const oid = id.trim();
  if (!oid) return { head };
  const counts = await git(root, [
    ...local,
    'rev-list',
    '--left-right',
    '--count',
    head + '...' + oid,
    '--',
  ]);
  const [ahead, behind] = counts.trim().split('\t').map(Number);
  if (ahead === undefined || behind === undefined) throw new Error('Invalid upstream counts.');
  return { head, upstream: { name: upstream, oid, ahead, behind } };
}

export async function historyPage(
  root: string,
  snapshot: History,
  filter: HistoryFilter,
  offset: number,
  search = ''
): Promise<HistoryPage> {
  await checkRoot(root);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid history offset.');
  if (typeof search !== 'string' || /[\0\r\n]/u.test(search))
    throw new Error('Enter a single line of text.');
  const { head, upstream } = snapshot;
  if (head === '(initial)') return { commits: [] };
  checkOid(head);
  const query = 'lease' in snapshot ? '' : search.trim();
  let range = head;
  if (filter !== 'all') {
    if (!upstream) throw new Error('No local upstream history.');
    checkOid(upstream.oid);
    range = filter === 'incoming' ? head + '..' + upstream.oid : upstream.oid + '..' + head;
  }
  const limit = 50;
  const args = [
    ...local,
    'log',
    ...plain,
    '--topo-order',
    ...(query ? ['--fixed-strings', '--regexp-ignore-case', '--grep=' + query] : []),
    '--skip=' + offset,
    '--max-count=' + (limit + 1),
    '-z',
    '--format=%H%x00%h%x00%s%x00%an%x00%aI',
    range,
    '--',
  ];
  const raw = await run(root, args, { locale: query ? 'C.UTF-8' : 'C' });
  const parts = decodeGit(raw!).split('\0');
  if (parts.pop() !== '' || parts.length % 5) throw new Error('Invalid history record.');
  const commits: CommitSummary[] = [];
  for (let i = 0; i < parts.length; i += 5) {
    if (commits.length === limit) return { commits, next: offset + limit };
    const [oid, short, title, author, date] = parts.slice(i, i + 5);
    if (!oid || !short || title === undefined || author === undefined || !date)
      throw new Error('Invalid history record.');
    checkOid(oid);
    commits.push({ oid, short, title, author, date });
  }
  return { commits };
}

export async function commitInfo(root: string, oid: string) {
  checkOid(oid);
  const raw = await git(root, [
    ...local,
    'show',
    ...plain,
    '--format=format:%H%x00%h%x00%T%x00%P%x00%s%x00%b%x00%B',
    oid,
    '--',
  ]);
  const [id, short, tree, parents, title, body, message, extra] = raw.split('\0');
  if (
    id !== oid ||
    !short ||
    !tree ||
    parents === undefined ||
    title === undefined ||
    body === undefined ||
    message === undefined ||
    extra !== undefined
  )
    throw new Error('Could not read the selected commit.');
  // Git hides parents at a shallow boundary. The stored commit still names them.
  const stored = parents ? undefined : await run(root, [...local, 'cat-file', 'commit', oid]);
  const shallow = stored?.toString().split('\n', 2)[1]?.startsWith('parent ') ?? false;
  return {
    short,
    tree,
    parents: parents ? parents.split(' ') : [],
    title,
    body: body.trimEnd(),
    message,
    shallow,
  };
}

export async function details(root: string, oid: string): Promise<CommitDetails> {
  await checkRoot(root);
  const { message, body, parents, shallow } = await commitInfo(root, oid);
  if (shallow) return { message, body, base: 'shallow boundary', files: [] };
  const base = parents.length === 0 ? 'root' : parents.length > 1 ? 'first parent' : 'parent';
  const paths = await run(
    root,
    [
      ...local,
      'diff-tree',
      '--no-commit-id',
      '-r',
      '-z',
      '--name-status',
      '-M',
      '--no-ext-diff',
      '--no-textconv',
      '--ignore-submodules=none',
      ...(parents[0] ? [parents[0]] : ['--root']),
      oid,
      '--',
    ],
    { maxBytes: 1024 * 1024 }
  );
  if (!paths) return { message, body, base, files: null };
  const parts = decodeGit(paths).split('\0');
  const files: Change[] = [];
  for (let i = 0; i < parts.length - 1;) {
    const code = parts[i++]?.[0];
    const oldPath = code === 'R' || code === 'C' ? parts[i++] : undefined;
    const path = parts[i++];
    if (!code || !path) throw new Error('Invalid changed path.');
    files.push(oldPath ? { code, path, oldPath } : { code, path });
  }
  return { message, body, base, files };
}
