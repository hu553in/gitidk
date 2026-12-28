import { type FileDiffMetadata, parsePatchFiles, processFile, trimPatchContext } from "@pierre/diffs";
import type { Region } from "./model";

export type RegionMatch = {
  hunkIndex: number;
  changeIndex: number;
  region: Region;
};

function sideStartBoundary(start: number, count: number): number {
  return start - (count === 0 ? 0 : 1);
}

export function parseSingleFileDiff(raw: string, collapsed = false): FileDiffMetadata | undefined {
  if (raw.length === 0) return undefined;
  const options = { disableLineMatching: true, throwOnError: true };
  const parsed = parsePatchFiles(raw, options);
  if (parsed.length !== 1) return undefined;
  const files = parsed[0]?.files;
  if (files?.length !== 1) return undefined;
  const file = files[0];
  if (!collapsed || file.hunks.length !== 1) return file;
  const hunk = file.hunks[0];
  if (hunk.deletionStart !== 1 || hunk.additionStart !== 1) return file;
  const context = 3;
  const tail = hunk.hunkContent.at(-1);
  const hideEofMarker = tail?.type === "context" && tail.lines > context && hunk.noEOFCRAdditions;
  const body = hideEofMarker ? raw.slice(0, raw.lastIndexOf("\n\\") + 1) : raw;
  const trimmed = trimPatchContext(body, context);
  if (trimmed === raw) return file;
  const sharedFinalCR = hideEofMarker && body.endsWith("\r\n");
  const contents = (lines: string[]) => lines.join("") + (sharedFinalCR || lines.at(-1) === "" ? "\r" : "");
  return processFile(trimmed, {
    ...options,
    oldFile: { name: file.prevName ?? file.name, contents: contents(file.deletionLines) },
    newFile: { name: file.name, contents: contents(file.additionLines) },
  });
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
