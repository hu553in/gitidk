import { dirname, basename, resolve } from "node:path";
import { lstat, stat, realpath } from "node:fs/promises";
import { checkRoot, git, status } from "./repository";
import { labels } from "./labels";
import type { Discard } from "./model";

export async function discard(
  action: Discard,
  confirm: (title: string, detail: string) => Promise<boolean>,
  trash: (file: string) => boolean,
) {
  const { root, side, file } = action.target;
  const name = file.path;
  const path = resolve(root, name);
  const remove = file.code === "?";
  if (
    side !== "changes" ||
    file.conflict ||
    file.submodule ||
    !["M", "D", "?"].includes(file.code) ||
    path !== root + "/" + name ||
    name.includes("\0")
  )
    throw Error("This change cannot be discarded here.");
  const stale = () => new Error("File or index changed. Review the updated diff before discarding.");
  async function snapshot() {
    await checkRoot(root);
    const current = await status(root);
    const change = current.changes.find((c) => c.path === name);
    if (
      !change ||
      change.code !== file.code ||
      change.conflict ||
      change.submodule ||
      current.branch !== action.revision.branch ||
      current.head !== action.revision.head
    )
      throw stale();
    const index = await git(root, ["ls-files", "--stage", "-z", "--", name]);
    const info = await lstat(path).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
    if (info?.isSymbolicLink() || index.startsWith("120000 "))
      throw Error("Use the terminal to discard changes to symbolic links.");
    if (remove ? index !== "" : !/^100(644|755) [0-9a-f]+ 0\t/.test(index) || index.split("\0").length !== 2)
      throw stale();
    if (!info && file.code !== "D") throw stale();
    if (info && (!info.isFile() || file.code === "D")) throw stale();
    let parent = dirname(path);
    while (true) {
      try {
        if ((await realpath(parent)).normalize() !== parent.normalize()) throw stale();
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT" || parent === root) throw e;
        parent = dirname(parent);
      }
    }
    const gitDir = (await git(root, ["rev-parse", "--absolute-git-dir"])).replace(/\n$/, "");
    if ((info ?? (await stat(parent))).dev !== (await stat(gitDir)).dev)
      throw Error("Discard requires the file and Git directory on the same volume.");
    return JSON.stringify([index, info?.ino, info?.size, info?.mtimeMs, info?.ctimeMs, info?.mode]);
  }
  const before = await snapshot();
  if (
    !(await confirm(
      remove ? labels.trash : labels.discard,
      remove
        ? `Move “${name}” in ${basename(root)} to the Trash?`
        : `Discard unstaged changes to “${name}” in ${basename(root)}? This cannot be undone. Staged changes will be kept.`,
    ))
  )
    return;
  if ((await snapshot()) !== before) throw stale();
  if (remove) {
    if (!trash(path)) throw Error("Could not move file to Trash.");
  } else await git(root, ["restore", "--worktree", "--", name]);
}
