import { type FileDiffMetadata, parsePatchFiles } from "@pierre/diffs";
import type { Region } from "./model";

export type RegionMatch = {
  hunkIndex: number;
  changeIndex: number;
  region: Region;
};

function sideStartBoundary(start: number, count: number): number {
  return start - (count === 0 ? 0 : 1);
}

export function parseSingleFileDiff(raw: string): FileDiffMetadata | undefined {
  if (raw.length === 0) return undefined;
  const parsed = parsePatchFiles(raw, {
    disableLineMatching: true,
    throwOnError: true,
  });
  if (parsed.length !== 1) return undefined;
  const files = parsed[0]?.files;
  if (files?.length !== 1) return undefined;
  return files[0];
}

export function locateRegions(file: FileDiffMetadata): RegionMatch[] {
  const matches: RegionMatch[] = [];
  for (let hunkIndex = 0; hunkIndex < file.hunks.length; hunkIndex++) {
    const hunk = file.hunks[hunkIndex];
    if (!hunk) continue;
    const oldBase = sideStartBoundary(hunk.deletionStart, hunk.deletionCount);
    const newBase = sideStartBoundary(hunk.additionStart, hunk.additionCount);
    for (let changeIndex = 0; changeIndex < hunk.hunkContent.length; changeIndex++) {
      const content = hunk.hunkContent[changeIndex];
      if (content?.type !== "change") continue;
      matches.push({
        hunkIndex,
        changeIndex,
        region: {
          oldStart: oldBase + (content.deletionLineIndex - hunk.deletionLineIndex) + 1,
          newStart: newBase + (content.additionLineIndex - hunk.additionLineIndex) + 1,
          oldCount: content.deletions,
          newCount: content.additions,
        },
      });
    }
  }
  return matches;
}

export function isFullChangeDiff(file: FileDiffMetadata): boolean {
  if (file.type !== "change") return false;
  if (file.mode === "120000" || file.prevMode === "120000") return false;
  if (file.hunks.length !== 1) return false;
  const hunk = file.hunks[0];
  if (!hunk) return false;
  if (hunk.collapsedBefore !== 0) return false;
  if (sideStartBoundary(hunk.deletionStart, hunk.deletionCount) !== 0) return false;
  if (sideStartBoundary(hunk.additionStart, hunk.additionCount) !== 0) return false;
  return hunk.hunkContent.some((content) => content.type === "change");
}

export function regions(raw: string): Region[] {
  if (raw.length === 0) return [];
  try {
    const file = parseSingleFileDiff(raw);
    if (!file) return [];
    return locateRegions(file).map((match) => match.region);
  } catch {
    return [];
  }
}
