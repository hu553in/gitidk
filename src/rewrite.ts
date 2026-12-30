import { lstatSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { git, reviewed, status } from "./repository";
import { commitInfo } from "./history";
import { singleLineLabel } from "./labels";
import {
  changedMessage,
  type CommitResult,
  type Confirm,
  type Edit,
  type LastCommit,
  type Revision,
  type Status,
} from "./model";

const progress = [
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "REBASE_HEAD",
  "rebase-apply",
  "rebase-merge",
  "sequencer",
  "BISECT_START",
  "BISECT_LOG",
];

async function review(root: string, s: Status) {
  if (s.branch === "(detached)" || s.head === "(initial)")
    throw Error("Choose a local branch with a commit.");
  const info = await commitInfo(root, s.head);
  if (info.shallow) throw Error("Cannot rewrite the shallow history boundary.");
  const refs = await git(root, [
    "--no-lazy-fetch",
    "--no-replace-objects",
    "for-each-ref",
    "--count=1",
    "--contains=" + s.head,
    "--format=%(objectname)",
    "refs/remotes/",
  ]);
  const dir = (await git(root, ["rev-parse", "--absolute-git-dir"])).replace(/\n$/, "");
  const head = await git(root, ["rev-parse", "HEAD", "--symbolic-full-name", "HEAD"]);
  if (head !== s.head + "\nrefs/heads/" + s.branch + "\n") throw Error("The current branch changed.");
  if (
    s.changes.some((file) => file.conflict) ||
    progress.some((name) => lstatSync(join(dir, name), { throwIfNoEntry: false }))
  )
    throw Error("Finish the Git operation in progress before rewriting history.");
  return { ...info, published: !!refs, staged: s.staged };
}

export async function lastCommit(root: string, revision: Revision): Promise<LastCommit> {
  const { short, title, message, published } = await review(root, await reviewed(root, revision));
  return { short, title, message, published };
}

export async function undo(root: string, s: Status, confirm: Confirm): Promise<CommitResult | undefined> {
  const before = await review(root, s);
  const { parents, short, title, message, published } = before;
  if (parents.length !== 1)
    throw Error("Undo requires a single parent. Root and merge commits cannot be undone.");
  const staging = s.staged.length
    ? "These changes will combine with your staged changes."
    : "These changes will return to Staged changes.";
  const warning = published
    ? "\n\nA known remote branch contains this commit. Undo rewrites local history only."
    : "";
  if (
    !(await confirm(
      "Undo last commit",
      `Undo ${short} “${singleLineLabel(title)}” on ${singleLineLabel(s.branch)} in ${singleLineLabel(root)}?\n\n` +
        staging +
        " Your working files will stay as they are." +
        warning,
    ))
  )
    return;
  if (!isDeepStrictEqual(before, await review(root, await reviewed(root, s))))
    throw Error("The commit, index or publication status changed. Review before undoing.");
  await git(root, ["reset", "--soft", parents[0], "--"]);
  return { head: parents[0], draft: message.replace(/\r?\n$/, "") };
}

export async function amend(action: Extract<Edit, { kind: "amend" }>, s: Status): Promise<CommitResult> {
  const { root, message } = action;
  const before = await review(root, s);
  if (action.published !== before.published)
    throw Error("Publication status changed. Review the commit again.");
  if (!changedMessage(before.message, message) || message.includes("\0"))
    throw Error("Enter a new commit message.");
  const expected = message.endsWith("\n") ? message : message + "\n";
  await git(
    root,
    [
      "--no-replace-objects",
      "-c",
      "i18n.commitEncoding=UTF-8",
      "commit",
      "--amend",
      "--only",
      "--allow-empty",
      "--cleanup=verbatim",
      "-F",
      "-",
    ],
    expected,
  );
  try {
    const after = await status(root);
    const info = await commitInfo(root, after.head);
    if (
      after.head !== s.head &&
      after.branch === s.branch &&
      info.tree === before.tree &&
      isDeepStrictEqual(info.parents, before.parents) &&
      isDeepStrictEqual(after.staged, s.staged) &&
      info.message === expected
    )
      return { head: after.head };
    return {
      head: after.head,
      warning: "Amended locally. A hook or another process changed the result. Review before pushing.",
    };
  } catch {
    return { head: "", warning: "Amended locally. Could not verify the new commit. Review before pushing." };
  }
}
