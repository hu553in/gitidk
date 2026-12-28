import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Patch, Target } from "./model";
import { checkDirectory, maxPatch, run } from "./repository";

async function workingBytes(path: string) {
  checkDirectory(dirname(path));
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || !info.size || info.size > maxPatch) return;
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
    const image = new Bun.Image(bytes, { maxPixels: 4096 * 4096 });
    const { format } = await image.metadata();
    if (format !== "png" && format !== "jpeg" && format !== "webp") return;
    // Metadata alone accepts truncated files. Validate the decode, then send the original bytes.
    await image.resize(1, 1, { filter: "nearest" }).png().bytes();
    return "data:image/" + format + ";base64," + bytes.toString("base64");
  } catch {
    return;
  }
}

export async function readImages({ root, file, side }: Target, diff: string[]): Promise<Patch["images"]> {
  const { path, oldPath, code } = file;
  if (side !== "staged" && side !== "changes") throw Error("Invalid diff side.");
  const disk = () =>
    workingBytes(join(root, path))
      .catch(() => undefined)
      .then(imageURL);
  if (code === "?") {
    const others = await run(root, ["ls-files", "-z", "--others", "--exclude-standard", "--", path], {
      bounded: true,
    });
    if (side !== "changes" || others?.toString() !== path + "\0") throw Error("File is no longer untracked.");
    const after = await disk();
    return after ? { after } : undefined;
  }

  const paths = oldPath ? [oldPath, path] : [path];
  const raw = await run(root, [...diff, "--raw", "--no-abbrev", "-z", "--", ...paths], { bounded: true });
  if (!raw) return;
  const [header, ...names] = raw.toString().split("\0");
  if (!isDeepStrictEqual(names, [...paths, ""])) return;
  const [from, to, oldID, newID, change] = header.slice(1).split(" ");
  if (change?.[0] !== code) return;
  const blob = async (id: string) => imageURL(await run(root, ["cat-file", "blob", id], { bounded: true }));
  const regular = (mode: string) => mode === "100644" || mode === "100755";
  if (code !== "A" && !regular(from)) return;
  if (code !== "D" && !regular(to)) return;
  const before = code === "A" ? undefined : await blob(oldID);
  if (code !== "A" && !before) return;
  if (code === "D") return { before };
  const after = side === "staged" ? await blob(newID) : await disk();
  if (after) return before ? { before, after } : { after };
}
