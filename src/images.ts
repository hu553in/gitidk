import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import pLimit from 'p-limit';

import { isSvg, localImagePath, maxMarkdownImages, maxPixels } from './media';
import type { MarkdownImages, Patch, Target } from './model';
import { checkDirectory, checkPath, checkRoot, literalPath, maxPatch, run } from './repository';

const maxImage = 3 * 1024 * 1024;
const maxGif = 2 * 1024 * 1024;
const maxGifPixels = 2_000_000;
const serial = pLimit(1);
const regular = (mode: string) => mode === '100644' || mode === '100755';
class PreviewLimit extends Error {}
const tooLarge = new PreviewLimit(
  'Image too large to preview. The limit is 3 MiB and 9 million pixels per image.'
);
const gifTooLarge = new PreviewLimit(
  'GIF too large to preview. The limit is 2 MiB and 2 million pixels.'
);

function limits(path: string) {
  return /\.gif$/iu.test(path)
    ? { maxBytes: maxGif, error: gifTooLarge }
    : { maxBytes: maxImage, error: tooLarge };
}

async function workingBytes(path: string, remaining = maxImage) {
  checkDirectory(dirname(path));
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size === 0) return;
    const limit = limits(path);
    if (info.size > limit.maxBytes) throw limit.error;
    if (info.size > remaining) return;
    const bytes = await Bun.file(file.fd)
      .slice(0, info.size + 1)
      .arrayBuffer();
    if (bytes.byteLength === info.size) return Buffer.from(bytes);
  } finally {
    await file.close();
  }
}

async function decodeImage(bytes?: Buffer, remainingPixels = maxPixels) {
  if (!bytes) return;
  try {
    const { format, width, height } = await new Bun.Image(bytes).metadata();
    if (!['png', 'jpeg', 'webp', 'avif', 'gif'].includes(format)) return;
    let pixels = width * height;
    if (format === 'gif') {
      // Bun reports the first frame. WebKit draws on the GIF's logical screen.
      const canvas = bytes.readUInt16LE(6) * bytes.readUInt16LE(8);
      pixels = Math.max(canvas, pixels);
      if (bytes.length > maxGif || pixels > maxGifPixels) throw gifTooLarge;
    }
    if (pixels > Math.min(maxPixels, remainingPixels)) throw tooLarge;
    // Metadata alone accepts truncated files. Validate the decode, then send the original bytes.
    const image = new Bun.Image(bytes, {
      maxPixels: format === 'gif' ? maxGifPixels : maxPixels,
      autoOrient: false,
    });
    await image.resize(1, 1, { filter: 'nearest' }).png().bytes();
    return { url: 'data:image/' + format + ';base64,' + bytes.toString('base64'), pixels };
  } catch (error) {
    if (error instanceof PreviewLimit) throw error;
    if (error instanceof Error && 'code' in error && error.code === 'ERR_IMAGE_TOO_MANY_PIXELS')
      throw bytes.toString('latin1', 0, 3) === 'GIF' ? gifTooLarge : tooLarge;
  }
}

const imageURL = async (bytes?: Buffer) => (await decodeImage(bytes))?.url;

async function markdownBytes(
  root: string,
  source: MarkdownImages['source'],
  path: string,
  remaining: number
) {
  if (source === 'working') return await workingBytes(join(root, path), remaining);
  // Read the mode and bytes together. Git separates the six-digit mode and the blob with NULs.
  const data = await run(root, ['--no-lazy-fetch', 'cat-file', '-Z', '--batch=%(objectmode)'], {
    input: (source === 'HEAD' ? 'HEAD:' : ':0:') + path + '\0',
    maxBytes: Math.min(limits(path).maxBytes, remaining) + 8,
  });
  if (data && regular(data.toString('ascii', 0, 6))) return data.subarray(7, -1);
}

export async function readMarkdownImages({ root, source, path, references }: MarkdownImages) {
  const gitDir = /(^|\/)\.git(\/|$)/iu;
  if (
    gitDir.test(path) ||
    !['HEAD', 'index', 'working'].includes(source) ||
    !Array.isArray(references) ||
    references.length > maxMarkdownImages
  )
    throw new Error('Invalid Markdown image request.');
  checkPath(path);
  await checkRoot(root);
  const urls: (string | null)[] = references.map(() => null);
  let remaining = 2 * maxImage;
  let remainingPixels = 2 * maxPixels;
  for (const [i, reference] of references.entries()) {
    if (!remaining) break;
    try {
      const name = localImagePath(reference);
      if (!name || gitDir.test(name)) continue;
      const asset = join(dirname(path), name);
      checkPath(asset);
      const bytes = await markdownBytes(root, source, asset, remaining);
      if (!bytes || bytes.length === 0) continue;
      if (isSvg(asset)) {
        const svg = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        if (svg.includes('\0') || /<!ENTITY\b/iu.test(svg)) continue;
        urls[i] = 'data:image/svg+xml;base64,' + bytes.toString('base64');
      } else {
        const budget = remainingPixels;
        const image = await serial(() => decodeImage(bytes, budget));
        if (!image) continue;
        remainingPixels -= image.pixels;
        urls[i] = image.url;
      }
      remaining -= bytes.length;
    } catch {
      continue;
    }
  }
  return urls;
}

export async function readImages(target: Target, diff: string[]) {
  try {
    return await serial(() => comparison(target, diff));
  } catch (error) {
    if (error instanceof PreviewLimit) return error.message;
    throw error;
  }
}

async function comparison({ root, file, side }: Target, diff: string[]): Promise<Patch['images']> {
  const { path, oldPath, code } = file;
  if (side !== 'staged' && side !== 'changes') throw new Error('Invalid diff side.');
  const disk = () =>
    workingBytes(join(root, path))
      .catch(error => {
        if (error instanceof PreviewLimit) throw error;
        return undefined;
      })
      .then(imageURL);
  if (code === '?') {
    const others = await run(
      root,
      ['ls-files', '-z', '--others', '--exclude-standard', '--', literalPath(path)],
      {
        maxBytes: maxPatch,
      }
    );
    if (side !== 'changes' || others?.toString() !== path + '\0')
      throw new Error('File is no longer untracked.');
    const after = await disk();
    return after ? { after } : undefined;
  }

  const paths = oldPath ? [oldPath, path] : [path];
  const raw = await run(
    root,
    [...diff, '--raw', '--no-abbrev', '-z', '--', ...paths.map(literalPath)],
    {
      maxBytes: maxPatch,
    }
  );
  if (!raw) return;
  const [header, ...names] = raw.toString().split('\0');
  if (!header || !isDeepStrictEqual(names, [...paths, ''])) return;
  const [from, to, oldID, newID, change] = header.slice(1).split(' ');
  if (!from || !to || !oldID || !newID || change?.[0] !== code) return;
  const blob = async (id: string, name: string) => {
    const limit = limits(name);
    const bytes = await run(root, ['--no-lazy-fetch', 'cat-file', 'blob', id], {
      maxBytes: limit.maxBytes,
    });
    if (!bytes) throw limit.error;
    return await imageURL(bytes);
  };
  if (code !== 'A' && !regular(from)) return;
  if (code !== 'D' && !regular(to)) return;
  const before = code === 'A' ? undefined : await blob(oldID, oldPath ?? path);
  if (code === 'D') return before ? { before } : undefined;
  if (code !== 'A' && !before) return;
  if (side === 'staged' && before && oldID === newID) return { before, after: before };
  const after = side === 'staged' ? await blob(newID, path) : await disk();
  if (after) return before ? { before, after } : { after };
}
