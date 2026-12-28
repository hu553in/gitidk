import type { CodeViewDiffItem } from "@pierre/diffs";
import type { Patch, Region } from "../model";
import { locateRegions, parseSingleFileDiff } from "../regions";

export function diffItem(patch: Patch, collapsed: boolean): CodeViewDiffItem<Region> | undefined {
  const fileDiff = parseSingleFileDiff(patch.raw, collapsed && !patch.compact);
  if (!fileDiff?.hunks.length) return;
  // Pierre keeps expanded gaps by hunk index. Don't reuse them across different hunk layouts.
  const id = fileDiff.isPartial
    ? "patch"
    : fileDiff.hunks.map((h) => h.hunkSpecs).join("") + fileDiff.additionLines.length;
  return {
    id,
    type: "diff",
    fileDiff,
    annotations: patch.partial
      ? locateRegions(fileDiff).map(({ region: metadata }) => ({
          side: metadata.oldCount ? "deletions" : "additions",
          lineNumber: metadata.oldCount ? metadata.oldStart : metadata.newStart,
          metadata,
        }))
      : [],
  };
}
