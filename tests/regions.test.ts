import { expect, test } from "bun:test";
import { DiffHunksRenderer } from "@pierre/diffs";
import { parseSingleFileDiff } from "../src/regions";

const header = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n";

const options = { diffStyle: "unified", collapsedContextThreshold: 0 } as const;

test("A collapsed diff shows and expands the unchanged lines after the last block", async () => {
  const raw = header + "@@ -1,5 +1,6 @@\n+added\n first\n second\n third\n fourth\n fifth\n";
  const diff = parseSingleFileDiff(raw, true)!;
  const renderer = new DiffHunksRenderer(options);
  const html = renderer.renderFullHTML(await renderer.asyncRender(diff));
  expect(html).toContain("third");
  expect(html).not.toContain("fourth");
  expect(html).toContain("2 unmodified lines");
  renderer.expandHunk(1, "up");
  const expanded = renderer.renderFullHTML(await renderer.asyncRender(diff));
  expect(expanded).toContain("fifth");
  expect(expanded).not.toContain("unmodified line");
  renderer.cleanUp();
});

test("Three lines after the last change fit without a separator", async () => {
  const raw = header + "@@ -1,3 +1,4 @@\n+added\n first\n second\n third\n";
  const renderer = new DiffHunksRenderer(options);
  const html = renderer.renderFullHTML(await renderer.asyncRender(parseSingleFileDiff(raw, true)!));
  expect(html).toContain("third");
  expect(html).not.toContain("unmodified line");
  renderer.cleanUp();
});

test("Replacing a final bare CR keeps the deleted line blank in a collapsed diff", async () => {
  const raw = header + "@@ -1,6 +1,6 @@\n 1\n 2\n 3\n 4\n 5\n-\r\n\\ No newline at end of file\n+hello\n";
  const renderer = new DiffHunksRenderer(options);
  const html = renderer.renderFullHTML(await renderer.asyncRender(parseSingleFileDiff(raw, true)!));
  expect(html).toContain("hello");
  expect(html).toContain("No newline at end of file");
  expect(html).not.toContain("undefined");
  renderer.cleanUp();
});

test.each([
  ["one line", " fourth", "1 unmodified line"],
  ["long tail", " fourth\n fifth\n sixth\n seventh", "4 unmodified lines"],
  ["bare CR", " \r", "1 unmodified line"],
])("Count a hidden tail without a final newline (%s)", async (_, tail, label) => {
  const count = 3 + tail.split("\n").length;
  const raw =
    header +
    `@@ -1,${count} +1,${count + 1} @@\n+added\n first\n second\n third\n${tail}\n\\ No newline at end of file\n`;
  const renderer = new DiffHunksRenderer(options);
  const html = renderer.renderFullHTML(await renderer.asyncRender(parseSingleFileDiff(raw, true)!));
  expect(html).toContain(label);
  expect(html).toContain("third");
  renderer.cleanUp();
});
