export const labels = {
  add: 'Add repositories…',
  refresh: 'Reload Git status for all repositories',
  refreshRepo: 'Reload Git status',
  noUpstream: 'No upstream configured for this branch',
  upstreamMismatch: 'Upstream does not match the local branch',
  expandAll: 'Expand all repositories with changes',
  expandUnstaged: 'Expand only unstaged changes',
  collapseAll: 'Collapse all repositories',
  tree: 'Show changed files as a folder tree',
  list: 'Show changed files as a flat list',
  hideClean: 'Hide repositories without changes',
  showClean: 'Show repositories without changes',
  group: 'Group repositories by parent folder',
  ungroup: 'Show repositories in a flat list',
  wrap: 'Wrap long lines in diffs',
  scroll: 'Scroll long lines horizontally in diffs',
  split: 'Show diffs side by side',
  unified: 'Show unified diffs',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  resetZoom: 'Reset zoom',
  quit: 'Quit GitIDK',
  staged: 'Staged changes',
  unstaged: 'Unstaged changes',
  conflicts: 'Merge conflicts',
  discard: 'Discard unstaged changes',
  trash: 'Move to Trash',
};

export const singleLineLabel = (text: string) =>
  text
    .replaceAll(/\r\n|[\n\v\f\r\u0085\u2028\u2029]/gu, '↵')
    .replaceAll('\t', '⇥')
    .replaceAll(
      /\p{Bidi_Control}/gu,
      ch => `⟨U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`
    );
