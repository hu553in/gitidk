import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import pLimit from "p-limit";
import type { Patch, Target } from "./model";
import { checkDirectory, maxPatch, run } from "./repository";

const maxImage = 3 * 1024 * 1024;
const maxPixels = 9_000_000;
const maxGif = 2 * 1024 * 1024;
const maxGifPixels = 2_000_000;
const serial = pLimit(1);
class PreviewLimit extends Error {}
const tooLarge = new PreviewLimit(
  "Image too large to preview. The limit is 3 MiB and 9 million pixels per image.",
);
const gifTooLarge = new PreviewLimit("GIF too large to preview. The limit is 2 MiB and 2 million pixels.");

function limits(path: string) {
  return /\.gif$/i.test(path)
    ? { maxBytes: maxGif, error: gifTooLarge }
    : { maxBytes: maxImage, error: tooLarge };
}

async function workingBytes(path: string) {
  checkDirectory(dirname(path));
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || !info.size) return;
    const limit = limits(path);
    if (info.size > limit.maxBytes) throw limit.error;
    const bytes = await Bun.file(file.fd)
      .slice(0, info.size + 1)
      .arrayBuffer();
    if (bytes.byteLength === info.size) return Buffer.from(bytes);
  } finally {
    await file.close();
  }
}

async function imageURL(bytes?: Buffer) {
  if (!bytes) return;
  try {
    const { format, width, height } = await new Bun.Image(bytes).metadata();
    if (!["png", "jpeg", "webp", "avif", "gif"].includes(format)) return;
    if (format === "gif") {
      // Bun reports the first frame. WebKit draws on the GIF's logical screen.
      const canvas = bytes.readUInt16LE(6) * bytes.readUInt16LE(8);
      if (bytes.length > maxGif || Math.max(canvas, width * height) > maxGifPixels) throw gifTooLarge;
    }
    // Metadata alone accepts truncated files. Validate the decode, then send the original bytes.
    const image = new Bun.Image(bytes, {
      maxPixels: format === "gif" ? maxGifPixels : maxPixels,
      autoOrient: false,
    });
    await image.resize(1, 1, { filter: "nearest" }).png().bytes();
    return "data:image/" + format + ";base64," + bytes.toString("base64");
  } catch (error) {
    if (error instanceof PreviewLimit) throw error;
    if (error instanceof Error && "code" in error && error.code === "ERR_IMAGE_TOO_MANY_PIXELS")
      throw bytes.toString("latin1", 0, 3) === "GIF" ? gifTooLarge : tooLarge;
    return;
  }
}

export async function readImages(target: Target, diff: string[]) {
  try {
    return await serial(() => comparison(target, diff));
  } catch (error) {
    if (error instanceof PreviewLimit) return error.message;
    throw error;
  }
}

async function comparison({ root, file, side }: Target, diff: string[]): Promise<Patch["images"]> {
  const { path, oldPath, code } = file;
  if (side !== "staged" && side !== "changes") throw Error("Invalid diff side.");
  const disk = () =>
    workingBytes(join(root, path))
      .catch((error) => {
        if (error instanceof PreviewLimit) throw error;
        return undefined;
      })
      .then(imageURL);
  if (code === "?") {
    const others = await run(root, ["ls-files", "-z", "--others", "--exclude-standard", "--", path], {
      maxBytes: maxPatch,
    });
    if (side !== "changes" || others?.toString() !== path + "\0") throw Error("File is no longer untracked.");
    const after = await disk();
    return after ? { after } : undefined;
  }

  const paths = oldPath ? [oldPath, path] : [path];
  const raw = await run(root, [...diff, "--raw", "--no-abbrev", "-z", "--", ...paths], {
    maxBytes: maxPatch,
  });
  if (!raw) return;
  const [header, ...names] = raw.toString().split("\0");
  if (!isDeepStrictEqual(names, [...paths, ""])) return;
  const [from, to, oldID, newID, change] = header.slice(1).split(" ");
  if (change?.[0] !== code) return;
  const blob = async (id: string, name: string) => {
    const limit = limits(name);
    const bytes = await run(root, ["cat-file", "blob", id], { maxBytes: limit.maxBytes });
    if (!bytes) throw limit.error;
    return imageURL(bytes);
  };
  const regular = (mode: string) => mode === "100644" || mode === "100755";
  if (code !== "A" && !regular(from)) return;
  if (code !== "D" && !regular(to)) return;
  const before = code === "A" ? undefined : await blob(oldID, oldPath ?? path);
  if (code !== "A" && !before) return;
  if (code === "D") return { before };
  if (side === "staged" && before && oldID === newID) return { before, after: before };
  const after = side === "staged" ? await blob(newID, path) : await disk();
  if (after) return before ? { before, after } : { after };
}
