import { lstatSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { CommitResult, Edit, Revision, Status } from "./model";
import { checkPath, checkRoot, configValues, git, status } from "./repository";
import { editRegion } from "./patch";
import { labels } from "./labels";

export { git, status } from "./repository";
export { patch } from "./patch";

export async function branches(root: string): Promise<string[]> {
  await checkRoot(root);
  const raw = await git(root, ["for-each-ref", "--format=%(refname:strip=2)", "refs/heads/"]);
  return raw.split("\n").filter(Boolean);
}

export async function commitHash(root: string, short: boolean) {
  await checkRoot(root);
  return (await git(root, ["rev-parse", short ? "--short" : "--verify", "HEAD"])).trim();
}

async function reviewed(root: string, revision: Revision, checkUpstream = false) {
  await checkRoot(root);
  const s = await status(root);
  if (s.head !== revision.head || s.branch !== revision.branch)
    throw Error("Repository revision changed. Review the current branch.");
  if (checkUpstream && s.upstream !== revision.upstream)
    throw Error("The upstream changed. Review the current branch.");
  return s;
}

async function editFiles(action: Extract<Edit, { kind: "files" }>, s: Status) {
  const { root, side, files } = action;
  const stage = side === "changes";
  if (stage && (action.all || files.length > 1) && files.some((f) => f.conflict))
    throw Error("Resolve conflicts and stage each resolved file separately.");
  const live = new Map(s[side].map((f) => [f.path, f]));
  const names = new Set(
    [...s.staged, ...s.changes].flatMap((f) => (f.oldPath ? [f.oldPath, f.path] : [f.path])),
  );
  const parents = new Set<string>();
  for (const name of names) {
    for (let i = name.indexOf("/"); i >= 0; i = name.indexOf("/", i + 1)) parents.add(name.slice(0, i));
  }
  const paths = new Set<string>();
  for (const file of files) {
    const { path, oldPath } = file;
    checkPath(path);
    const change = live.get(path);
    if (!isDeepStrictEqual(file, change))
      throw Error("File changed. Review the updated diff before retrying.");
    if (stage && file.dirtyOnly) continue;
    if (!file.submodule && lstatSync(join(root, path), { throwIfNoEntry: false })?.isDirectory())
      throw Error(path + " is a directory. Refusing recursive operation.");
    if (stage && file.conflict)
      await git(root, ["diff", "--check", "--no-ext-diff", "--no-textconv", "--", path]);
    paths.add(path);
    if (oldPath && file.code === "R") {
      checkPath(oldPath);
      if (
        (stage && lstatSync(join(root, oldPath), { throwIfNoEntry: false })) ||
        s.changes.some((f) => f.path === oldPath) ||
        live.has(oldPath)
      )
        throw Error("Cannot update rename. The old path is occupied.");
      paths.add(oldPath);
    }
  }
  for (const path of paths) {
    if (parents.has(path)) throw Error(path + " intersects another change.");
    for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) {
      if (names.has(path.slice(0, i))) throw Error(path + " intersects another change.");
    }
  }
  if (!paths.size) throw Error("Submodule contains only uncommitted changes.");
  const command = stage ? ["add"] : ["reset", "-q"];
  await git(
    root,
    [...command, "--pathspec-from-file=-", "--pathspec-file-nul"],
    [...paths].join("\0") + "\0",
  );
}

async function commit(action: Extract<Edit, { kind: "commit" }>, s: Status): Promise<CommitResult> {
  const { root, files, message } = action;
  if (!message.trim()) throw Error("Commit message cannot be empty.");
  if (!files.length || !isDeepStrictEqual(files, s.staged))
    throw Error("Staged content changed. Review the index again.");
  if (s.changes.some((f) => f.conflict)) throw Error("Resolve conflicts before committing.");
  const expectedTree = (await git(root, ["write-tree"])).trim();
  await git(root, ["commit", "-F", "-"], message);
  try {
    const after = await status(root);
    const [tree, parent] = (await git(root, ["show", "-s", "--format=%T %P", after.head])).trim().split(" ");
    if (
      tree !== expectedTree ||
      (parent ?? "(initial)") !== s.head ||
      after.head === s.head ||
      after.branch !== s.branch ||
      after.staged.length
    ) {
      return {
        head: after.head,
        warning: "Committed locally. The commit tree, branch or index changed. Review before pushing.",
      };
    }
    return { head: after.head };
  } catch {
    return {
      head: "",
      warning: "Committed locally. Could not verify the new commit. Review before pushing.",
    };
  }
}

async function pull(root: string, s: Status) {
  if (s.branch === "(detached)") throw Error("Cannot pull from a detached HEAD.");
  if (!s.upstream) throw Error(labels.noUpstream + ".");
  if (s.branch.includes("="))
    throw Error("Cannot pull a branch name containing '=' safely. Pull from the terminal.");
  const key = `branch.${s.branch}.mergeOptions`;
  if ((await configValues(root, key)).some(Boolean))
    throw Error("Cannot preserve " + key + ". Pull from the terminal.");
  await git(root, [
    "-c",
    key + "=--no-overwrite-ignore",
    "pull",
    "--ff-only",
    "--no-rebase",
    "--no-squash",
    "--no-autostash",
    "--no-recurse-submodules",
  ]);
}

async function switchBranch(action: Extract<Edit, { kind: "switch" }>) {
  const { root, branch, create } = action;
  if (
    !branch ||
    branch.startsWith("-") ||
    branch === "@" ||
    branch === "HEAD" ||
    branch.includes("\0") ||
    branch.includes("@{")
  )
    throw Error("Invalid branch name.");
  const args = ["switch", "--no-overwrite-ignore", "--no-recurse-submodules", "--no-guess"];
  await git(root, create ? [...args, "-c", branch] : [...args, "--", branch]);
}

export async function edit(action: Edit, onTransfer?: () => void): Promise<CommitResult | undefined> {
  if (action.kind === "files" && !action.files.length) return;
  if (action.kind === "push") {
    onTransfer?.();
    await push(action.root, action.revision);
    return;
  }
  const root = action.kind === "region" ? action.target.root : action.root;
  const checkUpstream = action.kind === "pull" || (action.kind === "commit" && action.push);
  const s = await reviewed(root, action.revision, checkUpstream);
  switch (action.kind) {
    case "files":
      await editFiles(action, s);
      return;
    case "commit": {
      const plan = action.push ? await preparePush(root, s) : undefined;
      const result = await commit(action, s);
      if (!plan || result.warning) return result;
      try {
        onTransfer?.();
        await push(root, { ...action.revision, head: result.head }, plan);
        return result;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return { ...result, warning: "Committed locally. Push failed. " + reason };
      }
    }
    case "fetch":
      onTransfer?.();
      await git(action.root, ["fetch", "--no-recurse-submodules"]);
      return;
    case "pull":
      await pull(action.root, s);
      return;
    case "switch":
      await switchBranch(action);
      return;
    case "region": {
      const { side, file } = action.target;
      const current = s[side].find((f) => f.path === file.path);
      if (!current || current.code !== "M" || current.conflict || current.submodule || current.oldPath)
        throw Error("Diff is stale. Review the current file.");
      await editRegion({ ...action, target: { ...action.target, file: current } });
      return;
    }
  }
}

function unsupported(reason: string): never {
  throw Error(reason + ". Push from the terminal.");
}

async function preparePush(root: string, { branch, head, upstream }: Revision) {
  if (branch === "(detached)") unsupported("Cannot push from a detached HEAD");
  if (!upstream || head === "(initial)") unsupported(labels.noUpstream);
  const ref = "refs/heads/" + branch;
  const remotes = await configValues(root, "branch." + branch + ".remote");
  const remote = remotes[0];
  if (remotes.length !== 1 || !remote || remote === "." || remote.startsWith("-"))
    unsupported("Expected a single upstream remote");
  const merges = await configValues(root, "branch." + branch + ".merge");
  if (merges.length !== 1 || merges[0] !== ref) unsupported(labels.upstreamMismatch);
  const urls = await git(root, ["remote", "get-url", "--push", "--all", "--", remote]);
  if (!urls.trim() || urls.trimEnd().includes("\n")) unsupported("Expected one destination in push URLs");

  const config = (key: string) => configValues(root, key);
  async function enabled(key: string) {
    return (await git(root, ["config", "--bool", "--default=false", "--get", "--", key])).trim() === "true";
  }
  const mode = (await config("push.default")).at(-1)?.toLowerCase();
  if (mode && !["simple", "current", "tracking", "upstream"].includes(mode))
    unsupported("Unsupported push.default " + mode);
  for (const key of ["branch." + branch + ".pushRemote", "remote.pushDefault"]) {
    if (((await config(key)).at(-1) ?? remote) !== remote) unsupported(key + " differs from upstream");
  }
  if ((await config("remote." + remote + ".push")).length) unsupported("Remote has a custom push refspec");
  if (await enabled("remote." + remote + ".mirror")) unsupported("Remote is a mirror");
  const recurse = (await config("push.recurseSubmodules")).at(-1);
  if (recurse === "only") unsupported("push.recurseSubmodules=only");
  const check =
    recurse === undefined
      ? await enabled("submodule.recurse")
      : recurse === "check" || recurse === "on-demand";
  const [up, dest] = (await git(root, ["rev-parse", "--symbolic-full-name", "@{upstream}", "@{push}"]))
    .trim()
    .split("\n");
  if (!up || up !== dest) unsupported("Push destination differs from upstream");
  return { remote, ref, urls, check };
}

export async function push(
  root: string,
  revision: Revision,
  expected?: Awaited<ReturnType<typeof preparePush>>,
) {
  const current = await reviewed(root, revision, true);
  const plan = await preparePush(root, current);
  if (expected && !isDeepStrictEqual(plan, expected))
    throw Error("Push settings changed. Review the destination before pushing.");
  await git(root, [
    "push",
    "--porcelain",
    "--no-follow-tags",
    plan.check ? "--recurse-submodules=check" : "--no-recurse-submodules",
    "--",
    plan.remote,
    current.head + ":" + plan.ref,
  ]);
}
