import { lstat, mkdir, readFile, realpath } from "node:fs/promises";
import { lstatSync, watch, type FSWatcher } from "node:fs";
import { isAbsolute, join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import writeFileAtomic from "write-file-atomic";
import { git } from "./git";
import { diffFontSize } from "./sizing";
import type { Workspace } from "./model";

const path =
  process.env.GITIDK_CONFIG_PATH || join(homedir(), "Library/Application Support/GitIDK/repos.json");
const defaults = {
  hide_clean_repos: false,
  group_by_parent: true,
  file_tree: true,
  collapse_unchanged: false,
  wrap_lines: false,
  split_diff: false,
};

export async function loadWorkspace(file = path): Promise<Workspace> {
  const empty = { repos: [], view: defaults };
  try {
    if (
      !(await lstat(file).catch((e) => {
        if (e.code !== "ENOENT") throw e;
      }))
    )
      return empty;
    const data = JSON.parse(await readFile(file, "utf8"));
    const repos = Array.isArray(data) ? data : data.repos;
    const view = { ...defaults, ...data.view };
    if (
      !Array.isArray(repos) ||
      !repos.every((p) => typeof p === "string" && isAbsolute(p)) ||
      (data.view !== undefined &&
        (!data.view || typeof data.view !== "object" || Array.isArray(data.view))) ||
      !Object.keys(defaults).every((k) => typeof view[k] === "boolean")
    )
      throw Error("Invalid workspace settings");
    return {
      repos: [...new Set<string>(repos)],
      view,
      width: Number.isFinite(data.width) ? data.width : undefined,
      fontSize: Number.isFinite(data.fontSize) ? diffFontSize(data.fontSize) : undefined,
    };
  } catch (error) {
    return {
      ...empty,
      error: `Cannot read ${file}. Settings are read-only. ${error}`,
    };
  }
}
export async function saveWorkspace(value: Workspace, file = path) {
  if (value.error) throw Error(value.error);
  await mkdir(dirname(file), { recursive: true });
  await writeFileAtomic(file, JSON.stringify(value, null, 2) + "\n", {
    mode: 0o600,
  });
}

export async function findRoot(dir: string) {
  const top = (await git(dir, ["rev-parse", "--show-toplevel"])).replace(/\n$/, "");
  if (!top || !isAbsolute(top)) throw Error("Choose a Git working tree");
  return realpath(top);
}

// Git replaces its index by rename. Observe the directory, including linked worktrees.
export function observe(root: string, notify: () => void, failed: () => void) {
  const marker = lstatSync(join(root, ".git"), { throwIfNoEntry: false });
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
      Date.now() - first > 700 ? 0 : 140,
    );
  }
  function add(dir: string, metadata: boolean) {
    try {
      const w = watch(dir, { recursive: true }, (_, file) => {
        const name = file?.replaceAll("\\", "/") ?? "";
        const inside = metadata || name.startsWith(".git/");
        if (
          inside &&
          !/^(?:\.git\/)?(?:index$|HEAD$|refs\/|packed-refs$|config$|info\/exclude$|MERGE_HEAD$|rebase[-/])/.test(
            name,
          )
        )
          return;
        if (!inside && /(^|\/)(node_modules|\.hutch|\.cache|target|\.next)\//.test(name)) return;
        changed();
      });
      w.on("error", () => {
        if (!closed) failed();
      });
      watchers.push(w);
      return true;
    } catch {
      return false;
    }
  }
  if (!add(root, false)) return;
  if (!marker.isDirectory())
    void git(root, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"])
      .then((paths) => {
        if (closed) return;
        for (const dir of new Set(paths.trimEnd().split("\n"))) {
          if (isAbsolute(dir) && resolve(dir) !== join(root, ".git")) add(dir, true);
        }
      })
      .catch(() => {});
  return () => {
    closed = true;
    clearTimeout(timer);
    for (const w of watchers) w.close();
  };
}
