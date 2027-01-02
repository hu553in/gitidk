# GitIDK

[![CI](https://github.com/hu553in/gitidk/actions/workflows/ci.yml/badge.svg)](https://github.com/hu553in/gitidk/actions/workflows/ci.yml)

Review changes across multiple local Git repositories in one macOS window. Stage or unstage a file,
a folder, or a single block of a diff, then commit and push from the same sidebar.

GitIDK runs Git locally and displays diffs in the system WebKit view.

## Install

GitIDK requires Apple silicon, macOS 14 or later and Safari 17.4 or later for its system WebKit
view. The first `git` on the app's `PATH` must be Git 2.45 or later. Previewing images from the
index or `HEAD` in Markdown requires Git 2.51 or later.

At startup GitIDK runs your interactive login shell once. Absolute directories in its `PATH` take
priority over the app's fallback paths. This lets Git hooks find tools such as Cargo when you launch
GitIDK from Finder. Restart GitIDK after changing your shell profile.

Install with [Homebrew](https://brew.sh):

```bash
brew install --cask hu553in/tap/gitidk
```

Or download `GitIDK-macos-arm64.zip` from [Releases](https://github.com/hu553in/gitidk/releases),
extract it and move `GitIDK.app` to Applications. You can also [build from source](#development).

The app has an ad hoc signature and is not notarized.

## Manage repositories

Press **⌘O** or click **+** to add one or more folders. Use the **…** menu to remove a repository or
a group from the sidebar. Removing a group also removes hidden clean repositories from the list. All
files stay on disk.

Use the buttons at the top of the sidebar to expand or collapse repositories.

| Button       | Action                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------- |
| **All**      | Expand every repository with changes and show all nonempty sections                         |
| **Unstaged** | Expand only repositories with unstaged changes and show their **Unstaged changes** sections |
| **None**     | Collapse all repositories                                                                   |

Hold **⌥** while clicking a group, repository, or section heading to expand or collapse all headings
of the same kind.

Press **⌘K** to open the command palette. Use the palette or the **View** menu to group repositories
by parent folder, hide clean repositories, or switch between a file list and a folder tree. Each
tree starts at the repository root. The tree shows chains of nested folders on one row until the
path branches.

When grouping is off, a gray parent path helps distinguish repositories with the same name. GitIDK
hides it when the sidebar is narrow. Hover over a repository name to see its full path.

Press **⌘R** to reload the local Git status of all repositories and refresh the open diff. For one
repository, choose **… → Reload Git status**. Both commands work offline.

## Review and stage changes

Click a file to open its diff. Use the chevrons in the header to expand or collapse unchanged lines.
The green plus marks staged changes, the amber dot marks unstaged changes, and the red warning marks
a conflict. When a file has both staged and unstaged changes, click that status in the diff header
to switch between them.

Press **⌘F** to search the open text diff, including removed lines and collapsed context. With focus
in Find or the diff, use **⌘G** for the next match, **⇧⌘G** for the previous one, and **Esc** to
close Find. In the search field, **Enter** and **⇧Enter** also step forward and back. In a compact
diff, Find searches only the lines GitIDK loaded.

Diffs start in a unified view with horizontal scrolling. Use **⌘K** or the **View** menu to turn on
**Wrap long lines in diffs** or **Show diffs side by side**. GitIDK remembers both settings
independently. In side-by-side view, Find counts matches on unchanged lines once per column. If the
pane gets too narrow for two columns, GitIDK switches to a unified view until you widen it again.

- In the sidebar, **+** stages changes and **−** unstages them. Each button acts on its file,
  folder, or section. Folder actions include collapsed subfolders in the same section.
- When tracked and untracked changes appear together, choose **… → Stage tracked changes** on the
  repository to leave new files out.
- In the diff gutter, one **+** or **−** button appears on the first changed line of each block. The
  button acts on the whole block.

After you stage, unstage, or discard a change, the diff stays open as long as the file has changes
in that section. Otherwise, GitIDK opens the next file in the same section, or the previous file if
you reached the end. When the section is empty, the diff closes. Click **×** in the header to close
it at any time.

### Edit files

Click the pencil button in the diff header to edit the working copy on disk without changing the Git
index. Editing is available when the file on disk is a regular UTF-8 file whose bytes match the diff
and whose line endings are all LF or all CRLF, within the 5 MiB diff limit. Binary, deleted,
conflicted files, symbolic links, submodules, mode-only changes, and pure renames cannot be edited
here.

Unstaged diffs open with diff colors; staged files that also have unstaged changes open the unstaged
version; staged-only files open as plain text. SVG and Markdown previews open as source. The whole
file is shown without collapsed lines, and **⌘F**, **⌘K**, wrap, side-by-side, and zoom continue to
work.

Click **Save** or press **⌘S** to write the file and open its unstaged diff. If the file now matches
the index, GitIDK moves to the next file.

Click **Cancel** to return to the diff. If you have unsaved edits when leaving, or when you save
after the file changed on disk, GitIDK asks whether to keep editing or discard your edits. GitIDK
checks that the file on disk still matches before saving, though another process can still modify it
in the moment before the replacement completes. Sidebar Git actions remain available while editing.

### Zoom the open diff

Press **⌘+** or **⌘=** to zoom in, **⌘−** to zoom out, and **⌘0** to reset. You can also hold **⌘**
and scroll, or use **View** or **⌘K**. While a text field has focus, zoom shortcuts and the **View**
zoom commands do nothing; **⌘K** and **⌘**-scrolling over the diff still zoom.

In text diffs and the file editor, zoom sets the code font for all repositories, from 10.5 to 24.5
px. The default is 12.5 px. GitIDK remembers the size.

Images open at **Fit**, which leaves small images at their original size. Click a detail to zoom in,
**⌥-click** to zoom out, and scroll without **⌘** to pan. Hover near the bottom of an image pair or
a zoomed image to see the scale.

Modified images show the old version on the left and the new one on the right. Each side zooms and
pans independently, and its **Fit** button resets only that side. Commands apply to the outlined
side, initially the right. Click, scroll, or focus an image to select it.

Zoom resets when the image changes, you open another file, or you switch between staged and unstaged
changes.

### Markdown previews

Open a `.md` or `.markdown` diff and choose **Preview Markdown** in **⌘K**. Added and deleted files
show one document. Modified files show both versions side by side with shared vertical scrolling,
even in unified mode. Staged changes compare HEAD with the index. Unstaged changes compare the index
with the working tree.

Use **Show Markdown source** to review individual changes or stage a block. **⌘F** opens search in
the source. Opening another file or switching between staged and unstaged changes returns to source.

Hover over a link to see its destination. Click or press **Enter** to open HTTP and HTTPS links in
your browser or `mailto:` links in your mail app.

Only Markdown preview loads remote images. WebKit requests HTTPS images without a referrer and uses
HTTPS for addresses that start with `//`. The image host can see the request.

Each side resolves relative images from the document's folder in that version of the repository. If
an image cannot load, its alt text stays visible (along with the address when accepted by the
renderer). Raw HTML is disabled. Preview requires WebAssembly and a full UTF-8 diff; if rendering
fails, GitIDK shows the source and hides **Preview Markdown** for that version.

### Image previews

Previewing PNG, JPEG, WebP, AVIF, or GIF files leaves them and the Git index unchanged. If either
version exceeds a limit, GitIDK skips the preview while keeping whole-file actions available.

Full SVG diffs open as isolated images (external styles and resources may be missing). Press **⌘K**
and choose **Show SVG source** to search or stage individual blocks, or **Preview SVG** to switch
back. Compact diffs and SVGs that cannot render open as source.

| Preview               | Limit per version                                                         |
| --------------------- | ------------------------------------------------------------------------- |
| PNG, JPEG, WebP, AVIF | 3 MiB, 9 million pixels                                                   |
| GIF                   | 2 MiB, 2 million pixels                                                   |
| Markdown              | 256 KiB, 5,000 lines                                                      |
| Images in Markdown    | 16 images, 6 MiB of local files, 18 million pixels of local raster images |

### Partial staging

You can stage individual blocks of ordinary text changes when the full patch fits within 5 MiB. For
larger patches, GitIDK tries to show a diff with less context. Use whole-file actions for renames
and files that end in a lone carriage return.

If `apply.whitespace` would rewrite a block, GitIDK rejects it so that only the text you reviewed
enters the index.

### Resolve conflicts

Resolve conflicts in your editor, then stage each resolved file separately. GitIDK runs
`git diff --check` on conflicted files before staging them. Git can flag leftover conflict markers
or whitespace errors. Use the terminal if you need to keep those lines.

### Discard changes

GitIDK cannot undo a discard. For a tracked file, **Discard unstaged changes** restores the version
in the index. For an untracked file, **Move to Trash** sends the file to the macOS Trash. Use the
terminal for symbolic links and submodules.

GitIDK checks the file and index again after you confirm. Another process can still save the file
between that check and the Git operation.

To restore several files at once, choose **… → Discard unstaged tracked changes…** on the
repository. Check the file count before you confirm. This restores modified and deleted regular
files from the index. It keeps staged changes and skips untracked files, ignored files, symbolic
links, submodules, conflicts, and intent-to-add entries. GitIDK also skips deleted files if another
file or directory blocks their path.

## Commit and push

**Commit** includes only staged changes. In the message field, press **Enter** for a new line or
**⌘Enter** to commit without pushing. GitIDK writes new and edited commit messages in UTF-8 and
clears any remaining drafts when you close the app. Hiding clean repositories keeps drafts in
memory. Choose **Show repositories without changes** to see them again.

**Commit + push** and **Push** require an upstream branch with the same name as the local branch.
Use the terminal for the first push or a custom destination. GitIDK does not automatically push tags
or submodules.

**Commit + push** checks the destination and push settings before committing. If GitIDK cannot use
those settings, it keeps your staged changes and draft intact. It repeats the checks before pushing
in case a Git hook changed the destination. If the push fails after a successful commit, your commit
stays local. Review the error and retry with **Push**. A failed push keeps the repository visible
until the branch is back in sync with its upstream or you dismiss the warning.

GitIDK runs one write operation at a time per repository. Other repositories remain available. When
you quit, GitIDK waits for active operations and settings writes to finish. If only Fetch or Push is
still running, you can quit again to exit. Check the remote before retrying an interrupted push.

## Work with branches and remotes

Click the branch name to switch to another local branch. If the last checkout in Git's reflog points
to another local branch, it appears first with a **Previous** hint. To create a branch at the
current `HEAD`, enter a new name and choose **Create and switch to**. Git carries over compatible
local changes and stops if switching would overwrite them.

The **…** menu next to the branch name contains these actions.

- **Fetch** updates remote-tracking branches and the ahead and behind counts. It leaves your working
  files alone. GitIDK does not fetch in the background, so the counts reflect the last known remote
  state.
- **Pull (fast-forward only)** advances the current branch to its upstream without a merge commit,
  rebase, or automatic stash. Git stops if the histories have diverged. Use the terminal if the
  branch name contains `=` or `branch.<name>.mergeOptions` has a nonempty value.
- **Copy commit hash** copies the current commit ID. Choose **Short** for Git's abbreviation or
  **Full** for the complete ID.

### Review commit history

Choose **… → Commit history…**. **All** follows the current commit and its ancestors. **Outgoing**
shows commits only on your side of the upstream comparison. **Incoming** shows commits only on the
upstream side. GitIDK uses local refs and keeps both tips fixed while you scroll. To refresh the
comparison, close the dialog, fetch, and reopen it.

Press **⌘F** in history to search commit subjects and bodies across the entire selected range. Git
matches literal text and ignores case. Counts still show the full ranges. Press **Esc** in the field
to clear the search. Use **↓** and **↑** to move between commits, then **Enter** to expand or
collapse one. Force push review always shows the unfiltered incoming history.

Expand a commit to read its message and changed paths. A merge shows changes against its first
parent. A root commit shows all added files. If Git's path list exceeds 1 MiB, the message stays
available and GitIDK leaves the list to the terminal. Copy the short hash, full hash, or full
message, or choose **Create branch…** to make a local branch at that commit. Your current branch
stays checked out. The new branch has no upstream.

### Correct the last commit

Use the repository's **…** menu or expand **HEAD** in history. Finish any Git operation first. Both
actions need a local branch and refuse a shallow boundary.

- **Undo last commit…** moves the branch to the commit's only parent. The changes combine with any
  staged work. Your working files stay intact. GitIDK opens **Staged changes** and restores the
  commit message if the draft is empty. Root and merge commits cannot be undone here.
- **Edit last commit message…** opens the full message in a separate editor. Choose **Save message**
  or press **⌘Enter** to save. You can edit root, merge, and empty commits. Git runs your commit
  hooks and honors signing settings. Staged work and your regular draft stay separate.

Both actions rewrite local history. Neither pushes. The publication warning uses known remote
branches, so it can miss commits published since your last fetch.

**Force push (with lease)…** can remove commits from the remote branch, even when **Outgoing** is
empty after an undo. Review **Incoming** and coordinate with anyone using that branch. Check the
destination and commit IDs before confirming. GitIDK requires a matching fetch and push destination
and the exact reviewed upstream commit. Shallow clones need the full history before GitIDK can
review a force push. If the remote moved, fetch and review again.

## Open files and copy paths

Choose **… → Copy path** on a file or folder, then select **Relative to repository root** or
**Absolute**.

**Reveal in Finder** works for files, folders, and repositories. If macOS detects Zed or VS Code,
the menu also offers to open the item in that editor.

Choose **… → Open in Terminal** on a repository, folder, or group. GitIDK uses the macOS app for
Unix executables. If Rex is installed, **Open in Rex** appears alongside it. Both commands open the
parent folder for a group.

## Settings

GitIDK stores the repository list and view settings in
`~/Library/Application Support/GitIDK/settings.json`. Set `GITIDK_SETTINGS_PATH` to use a separate
settings file. Choose **Help → Reveal settings file in Finder** to locate the active file. If GitIDK
cannot read your settings, it leaves the file untouched. Fix the file and reopen the app.

## Development

Install the macOS Command Line Tools, Bun and Node.js. See [package.json](package.json) for the
toolchain versions. The image preview tests require Git 2.51 or later on `PATH`.

Install the check tools, dependencies, and Git hooks:

```bash
brew install actionlint clang-format cocogitto shellcheck
bun ci
```

Run `bun dev` to build and start the app.

Bun patches Pierre Diffs. When upgrading Pierre, check that Find jumps directly to a hidden match
and that folding preserves literal hunk headers inside a line. Git adds a single LF before its "No
newline" marker. The parser must preserve any preceding CR as file content.

Run `bun check:static` for pre-commit checks or `bun check:static:fix` to apply fixes first. The
first run downloads the Electrobun SDK. `bun check:all` also audits dependencies, runs the tests in
temporary repositories and builds the app. Use `bun check:fix` to apply fixes before the full check.

`bun run test` runs only the tests and needs the SDK from an earlier check. UI tests open the
production view in the system WebKit and connect it to the real main process.

To build and open the app on Apple silicon:

```bash
bun run build
open build/stable-macos-arm64/GitIDK.app
```

### Releases

Configure Git to sign commits with a key GitHub recognizes. You need permission to push to `main`
and create `v*` tags.

From a clean `main` checkout tracking `origin/main`, run:

```bash
bun release:patch
```

Use `bun release:minor` or `bun release:major` for a larger bump. CI checks the app, publishes the
ZIP and generated release notes, and opens a cask update PR in
[`hu553in/homebrew-tap`](https://github.com/hu553in/homebrew-tap). Set the `HOMEBREW_TAP_TOKEN`
Actions secret with **Contents** and **Pull requests** read/write access on the tap.

## License

[MIT](LICENSE). Packaged apps include `LICENSE` and `THIRD_PARTY_LICENSES.txt` in
`Contents/Resources/app`.
