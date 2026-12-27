import { join } from "node:path";
import type { Bridge, Editor } from "./model";
import { checkPath } from "./repository";

const editorBundles: Record<Editor, string> = {
  Zed: "dev.zed.Zed",
  "VS Code": "com.microsoft.VSCode",
};

const detectScript = `
  ObjC.import("AppKit")
  function run(ids) {
    const workspace = $.NSWorkspace.sharedWorkspace
    return ids.filter(id => !workspace.URLForApplicationWithBundleIdentifier(id).isNil()).join(",")
  }
`;

export async function editors(): Promise<Editor[]> {
  try {
    const child = Bun.spawn(
      ["/usr/bin/osascript", "-l", "JavaScript", "-e", detectScript, "--", ...Object.values(editorBundles)],
      { stdin: "ignore", stdout: "pipe", stderr: "ignore" },
    );
    const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    if (code !== 0) return [];
    const found = out.trim().split(",");
    return (Object.keys(editorBundles) as Editor[]).filter((name) => found.includes(editorBundles[name]));
  } catch {
    return [];
  }
}

export async function open({ root, path, app }: Bridge["bun"]["requests"]["open"]["params"]): Promise<void> {
  let target = root;
  if (path !== undefined) {
    if (typeof path !== "string") throw Error("Invalid Git path");
    checkPath(path);
    target = join(root, path);
  }
  if (app !== "Finder" && (typeof app !== "string" || !Object.hasOwn(editorBundles, app)))
    throw Error("Unsupported application");
  const args = app === "Finder" ? ["-R"] : ["-b", editorBundles[app]];
  const child = Bun.spawn(["/usr/bin/open", ...args, target], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  const [err, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw Error(err.trim() || "open exited with code " + code);
}
