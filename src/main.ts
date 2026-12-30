import Electrobun, { BrowserView, BrowserWindow, Screen, ApplicationMenu, Utils } from "electrobun/main";
import { dlopen } from "bun:ffi";
import pLimit from "p-limit";
import { homedir } from "node:os";
import { status, branchChoices, reviewPush, commitHash, patch, edit } from "./git";
import { history, historyPage, details } from "./history";
import { lastCommit } from "./rewrite";
import { discard } from "./discard";
import { readMarkdownImages } from "./images";
import { labels } from "./labels";
import { externalURL } from "./media";
import { installedApps, open, revealFile } from "./open";
import { settingsPath, findRoot, loadWorkspace, saveWorkspace, observe } from "./workspace";
import { clampSidebar, diffFontSize, windowMinHeight, windowMinWidth } from "./sizing";
import type { Bridge, Action, Update, Workspace, Command } from "./model";

// Finder does not load the shell profile used by Git hooks.
process.env.PATH = [
  ...new Set([
    ...(process.env.PATH ?? "").split(":").filter(Boolean),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    homedir() + "/.bun/bin",
  ]),
].join(":");

const scan = pLimit(5);
const settings = Symbol("workspace");
const writes = new Map<string | symbol, "local" | "transfer">();
const watchers = new Map<string, () => void>();
let workspace = await loadWorkspace();
let closing = false;

function registered(root: string) {
  if (!workspace.repos.includes(root)) throw Error("Repository is no longer open");
  return root;
}

function stopWatching(root: string) {
  watchers.get(root)?.();
  watchers.delete(root);
}

function menu() {
  const { view } = workspace;
  ApplicationMenu.setApplicationMenu([
    {
      label: "GitIDK",
      submenu: [
        { role: "about", label: "About GitIDK" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "showAll" },
        { type: "separator" },
        { role: "quit", label: labels.quit, accelerator: "Command+Q" },
      ],
    },
    {
      label: "File",
      submenu: [
        { label: labels.add, enabled: !workspace.error, action: "add", accelerator: "Command+O" },
        { label: labels.refresh, enabled: !workspace.error, action: "refresh", accelerator: "Command+R" },
      ],
    },
    {
      label: "Edit",
      submenu: ["undo", "redo", "cut", "copy", "paste", "selectAll"].map((role) => ({ role })),
    },
    {
      label: "View",
      enabled: !workspace.error,
      submenu: [
        { label: labels.expandAll, action: "all" },
        { label: labels.expandUnstaged, action: "unstaged" },
        { label: labels.collapseAll, action: "none" },
        { type: "separator" },
        {
          label: labels.hideClean,
          checked: view.hide_clean_repos,
          action: "hide_clean_repos",
        },
        {
          label: labels.group,
          checked: view.group_by_parent,
          action: "group_by_parent",
        },
        { label: labels.tree, checked: view.file_tree, action: "file_tree" },
        { type: "separator" },
        { label: labels.wrap, checked: view.wrap_lines, action: "wrap_lines" },
        { label: labels.split, checked: view.split_diff, action: "split_diff" },
        { type: "separator" },
        { label: labels.zoomIn, action: "zoomIn", accelerator: "Command+Plus" },
        { label: labels.zoomOut, action: "zoomOut", accelerator: "Command+-" },
        { label: labels.resetZoom, action: "resetZoom", accelerator: "Command+0" },
      ],
    },
    {
      label: "Window",
      submenu: [{ role: "minimize" }, { role: "zoom" }, { role: "toggleFullScreen" }],
    },
    {
      label: "Help",
      submenu: [
        { label: "GitHub repository", action: "github" },
        { label: "Reveal settings file in Finder", action: "revealSettings" },
      ],
    },
  ]);
}

async function revealSettings() {
  try {
    if (await revealFile(settingsPath)) return;
    await Utils.showMessageBox({
      type: "info",
      title: "GitIDK",
      message: "No settings file yet",
      detail: `GitIDK creates this file when you add a repository or change a view setting.\n\n${settingsPath}`,
      buttons: ["OK"],
    });
  } catch (error) {
    await Utils.showMessageBox({
      type: "warning",
      title: "GitIDK",
      message: "Could not reveal the settings file in Finder",
      detail: error instanceof Error ? error.message : String(error),
      buttons: ["OK"],
    });
  }
}

async function write<T>(keys: (string | symbol)[], run: () => Promise<T>) {
  if (closing || keys.some((key) => writes.has(key)))
    throw Error("Wait for the current operation to finish.");
  for (const key of keys) writes.set(key, "local");
  try {
    return await run();
  } finally {
    for (const key of keys) writes.delete(key);
    if (closing && !writes.size) setTimeout(() => Utils.quit(), 0);
  }
}

async function changeWorkspace(update: Update) {
  if (workspace.error) throw Error(workspace.error);
  const next: Workspace = { ...workspace };
  let removed: string[] = [];
  if ("add" in update) {
    const paths = await Utils.openFileDialog({
      canChooseDirectory: true,
      canChooseFiles: false,
      allowsMultipleSelection: true,
    });
    const roots = new Set(next.repos);
    const failed: string[] = [];
    for (const path of paths.filter(Boolean)) {
      try {
        roots.add(await findRoot(path));
      } catch {
        failed.push(path);
      }
    }
    if (failed.length)
      await Utils.showMessageBox({
        type: "warning",
        title: "GitIDK",
        message: "Could not open these folders as Git repositories",
        detail: failed.join("\n"),
        buttons: ["OK"],
      });
    next.repos = [...roots];
  } else if ("remove" in update) {
    removed = update.remove;
    const targets = new Set(removed);
    next.repos = next.repos.filter((r) => !targets.has(r));
  } else if ("toggle" in update) {
    next.view = { ...next.view, [update.toggle]: !next.view[update.toggle] };
  } else if ("fontSize" in update) {
    next.fontSize = diffFontSize(update.fontSize);
    if (next.fontSize === workspace.fontSize) return workspace;
  } else if (Number.isFinite(update.width)) next.width = clampSidebar(update.width);
  await saveWorkspace(next);
  workspace = next;
  for (const root of removed) stopWatching(root);
  if ("toggle" in update && update.toggle !== "collapse_unchanged") menu();
  return workspace;
}

async function confirm(label: string, message: string) {
  const { response } = await Utils.showMessageBox({
    type: "warning",
    title: "GitIDK",
    message,
    buttons: ["Cancel", label],
    cancelId: 0,
    defaultId: 0,
  });
  return response === 1;
}

function perform(action: Action) {
  const root = registered(
    action.kind === "discard" || action.kind === "region" ? action.target.root : action.root,
  );
  return write([root], async () => {
    if (action.kind !== "discard" && action.kind !== "discardTracked")
      return edit(
        action,
        () => {
          writes.set(root, "transfer");
        },
        confirm,
      );
    await discard(action, confirm, Utils.moveToTrash);
    return undefined;
  });
}

const rpc = BrowserView.defineRPC<Bridge>({
  maxRequestTime: Infinity,
  handlers: {
    requests: {
      workspace: () => workspace,
      update: (update) => {
        const removed = "remove" in update ? update.remove : [];
        if (!Array.isArray(removed)) throw Error("Invalid repository list");
        return write([settings, ...removed], () => changeWorkspace(update));
      },
      status: (root) =>
        scan(() => {
          registered(root);
          if (!watchers.has(root)) {
            const close = observe(
              root,
              () => rpc.send.changed(root),
              () => stopWatching(root),
            );
            if (close) watchers.set(root, close);
          }
          return status(root);
        }),
      branches: (root) => branchChoices(registered(root)),
      reviewPush: ({ root, revision }) => reviewPush(registered(root), revision),
      history: ({ root, revision }) => history(registered(root), revision),
      historyPage: ({ root, history, filter, offset, search }) =>
        historyPage(registered(root), history, filter, offset, search),
      details: ({ root, oid }) => details(registered(root), oid),
      lastCommit: ({ root, revision }) => lastCommit(registered(root), revision),
      copyHash: async ({ root, short }) => {
        Utils.clipboardWriteText(await commitHash(registered(root), short));
      },
      patch: (target) => {
        registered(target.root);
        return patch(target);
      },
      markdownImages: (request) => {
        registered(request.root);
        return readMarkdownImages(request);
      },
      edit: perform,
      installedApps,
      open: (target) => {
        registered(target.root);
        return open(target);
      },
    },
    messages: {
      copy: Utils.clipboardWriteText,
      openExternal: (value) => {
        const url = externalURL(value);
        if (url) Utils.openExternal(url);
      },
      quit: () => {
        Utils.quit();
      },
    },
  },
});
Electrobun.events.on("before-quit", (event) => {
  if (writes.size && (!closing || [...writes.values()].includes("local"))) event.response = { allow: false };
  closing = true;
});
Electrobun.events.on("application-menu-clicked", ({ data: { action } }) => {
  if (action === "github") Utils.openExternal("https://github.com/hu553in/gitidk");
  else if (action === "revealSettings") void revealSettings();
  else rpc.send.command(action as Command);
});
menu();
const area = Screen.getPrimaryDisplay().workArea;
const width = Math.max(windowMinWidth, Math.min(1480, area.width - 56));
const height = Math.max(windowMinHeight, Math.min(960, area.height - 56));
const window = new BrowserWindow({
  title: "GitIDK",
  titleBarStyle: "hiddenInset",
  trafficLightOffset: { x: 5, y: 11 },
  rpc,
  url: "views://main/index.html",
  frame: {
    width,
    height,
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + Math.round((area.height - height) / 2),
  },
});
const native = dlopen(import.meta.dir + "/window.dylib", {
  configureWindow: { args: ["ptr", "double", "double"], returns: "void" },
});
native.symbols.configureWindow(window.ptr, windowMinWidth, windowMinHeight);
