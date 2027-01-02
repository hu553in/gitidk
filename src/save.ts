import writeFileAtomic from 'write-file-atomic';

import type { Save } from './model';
import { checkRoot, readWorkingFile } from './repository';

export async function save({ target: { root, file }, original, text }: Save) {
  await checkRoot(root);
  const expected = Buffer.from(original);
  const entry = readWorkingFile(root, file.path, { exact: expected.length });
  if (entry.kind === 'blocked')
    throw new Error('Cannot save through a symbolic link or non-regular file.');
  if (entry.kind !== 'file' || !entry.bytes.equals(expected)) return { stale: true } as const;
  await writeFileAtomic(entry.file, text);
}
