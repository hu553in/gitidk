import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { InstalledApp, OpenTarget } from "./model";
import { checkDirectory, checkPath } from "./repository";

const appBundles: Record<InstalledApp, string> = {
  Zed: "dev.zed.Zed",
  "VS Code": "com.microsoft.VSCode",
  // Rex 1.0.2 opens folders but doesn't register for public.unix-executable.
  // Revisit this separate entry if Rex adds default terminal support.
  Rex: "com.superlogical.rex",
};

const detectScript = `
  ObjC.import("AppKit")
  function run(ids) {
    const workspace = $.NSWorkspace.sharedWorkspace
    return ids.filter(id => !workspace.URLForApplicationWithBundleIdentifier(id).isNil()).join(",")
  }
`;

const terminalScript = `
  ObjC.import("AppKit")
  const type = $.NSClassFromString("UTType").typeWithIdentifier("public.unix-executable")
  const app = $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenContentType(type)
  app.isNil() ? "" : ObjC.unwrap(app.path)
`;

async function lookup(script: string, ...args: string[]) {
  try {
    const child = Bun.spawn(["/usr/bin/osascript", "-l", "JavaScript", "-e", script, "--", ...args], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    });
    const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    return code === 0 ? out.trim() : "";
  } catch {
    return "";
  }
}

export async function installedApps(): Promise<InstalledApp[]> {
  const found = (await lookup(detectScript, ...Object.values(appBundles))).split(",");
  return (Object.keys(appBundles) as InstalledApp[]).filter((name) => found.includes(appBundles[name]));
}

export async function open({ root, path, app, group }: OpenTarget): Promise<void> {
  const terminal = app === "Terminal" || app === "Rex";
  if (group !== undefined && (!terminal || group !== true || path !== undefined))
    throw Error("Invalid parent folder request.");
  let target = group ? dirname(root) : root;
  if (path !== undefined) {
    if (typeof path !== "string") throw Error("Invalid Git path");
    checkPath(path);
    target = join(root, path);
  }
  let args: string[];
  if (app === "Terminal") {
    const handler = await lookup(terminalScript);
    if (!isAbsolute(handler) || !handler.endsWith(".app"))
      throw Error("No default terminal application found.");
    args = ["-a", handler];
  } else {
    if (app !== "Finder" && (typeof app !== "string" || !Object.hasOwn(appBundles, app)))
      throw Error("Unsupported application");
    args = app === "Finder" ? ["-R"] : ["-b", appBundles[app]];
  }
  if (terminal) checkDirectory(target);
  const child = Bun.spawn(["/usr/bin/open", ...args, target], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  const [err, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw Error(err.trim() || "open exited with code " + code);
}

export async function revealFile(file: string) {
  const entry = await lstat(file).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!entry) return false;
  const root = entry.isDirectory()
    ? await realpath(file)
    : join(await realpath(dirname(file)), basename(file));
  await open({ root, app: "Finder" });
  return true;
}
