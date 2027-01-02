import { dlopen } from 'bun:ffi';
import { homedir } from 'node:os';

import Electrobun, {
  ApplicationMenu,
  type ApplicationMenuItemConfig,
  BrowserView,
  BrowserWindow,
  Screen,
  Utils,
} from 'electrobun/main';
import pLimit from 'p-limit';

import { discard } from './discard';
import { branchChoices, commitHash, edit, patch, reviewPush, status } from './git';
import { details, history, historyPage } from './history';
import { readMarkdownImages } from './images';
import { labels, singleLineLabel } from './labels';
import { externalURL } from './media';
import type { Action, Bridge, Command, Update, Workspace } from './model';
import { installedApps, open, revealFile } from './open';
import { editableText } from './patch';
import { lastCommit } from './rewrite';
import { save } from './save';
import { configurePath } from './shellPath';
import { clampSidebar, diffFontSize, windowMinHeight, windowMinWidth } from './sizing';
import { findRoot, loadWorkspace, observe, saveWorkspace, settingsPath } from './workspace';

const pathReady = configurePath(homedir(), process.env);
const scan = pLimit(5);
const settings = Symbol('workspace');
const writes = new Map<string | symbol, 'local' | 'transfer'>();
const watchers = new Map<string, () => void>();
let workspace = await loadWorkspace();
let closing = false;
let unsaved: { root: string; path: string } | null = null;

function registered(root: string) {
  if (!workspace.repos.includes(root)) throw new Error('Repository is no longer open');
  return root;
}

function stopWatching(root: string) {
  watchers.get(root)?.();
  watchers.delete(root);
}

function menu() {
  const { view } = workspace;
  const items = [
    {
      label: 'GitIDK',
      submenu: [
        { role: 'about', label: 'About GitIDK' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'showAll' },
        { type: 'separator' },
        { role: 'quit', label: labels.quit, accelerator: 'Command+Q' },
      ],
    },
    {
      label: 'File',
      submenu: [
        { label: labels.add, enabled: !workspace.error, action: 'add', accelerator: 'Command+O' },
        {
          label: labels.refresh,
          enabled: !workspace.error,
          action: 'refresh',
          accelerator: 'Command+R',
        },
      ],
    },
    {
      label: 'Edit',
      submenu: ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'].map(role => ({ role })),
    },
    {
      label: 'View',
      enabled: !workspace.error,
      submenu: [
        { label: labels.expandAll, action: 'all' },
        { label: labels.expandUnstaged, action: 'unstaged' },
        { label: labels.collapseAll, action: 'none' },
        { type: 'separator' },
        {
          label: labels.hideClean,
          checked: view.hide_clean_repos,
          action: 'hide_clean_repos',
        },
        {
          label: labels.group,
          checked: view.group_by_parent,
          action: 'group_by_parent',
        },
        { label: labels.tree, checked: view.file_tree, action: 'file_tree' },
        { type: 'separator' },
        { label: labels.wrap, checked: view.wrap_lines, action: 'wrap_lines' },
        { label: labels.split, checked: view.split_diff, action: 'split_diff' },
        { type: 'separator' },
        { label: labels.zoomIn, action: 'zoomIn', accelerator: 'Command+Plus' },
        { label: labels.zoomOut, action: 'zoomOut', accelerator: 'Command+-' },
        { label: labels.resetZoom, action: 'resetZoom', accelerator: 'Command+0' },
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'toggleFullScreen' }],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'GitHub repository', action: 'github' },
        { label: 'Reveal settings file in Finder', action: 'revealSettings' },
      ],
    },
  ] satisfies {
    label: string;
    enabled?: boolean;
    submenu: (ApplicationMenuItemConfig & { action?: Command | 'github' | 'revealSettings' })[];
  }[];
  ApplicationMenu.setApplicationMenu(items);
  return items.flatMap(({ submenu }) =>
    submenu.flatMap(item => ('action' in item ? [item.action] : []))
  );
}

async function revealSettings() {
  try {
    if (await revealFile(settingsPath)) return;
    await Utils.showMessageBox({
      type: 'info',
      title: 'GitIDK',
      message: 'No settings file yet',
      detail: `GitIDK creates this file when you add a repository or change a view setting.\n\n${settingsPath}`,
      buttons: ['OK'],
    });
  } catch (error) {
    await Utils.showMessageBox({
      type: 'warning',
      title: 'GitIDK',
      message: 'Could not reveal the settings file in Finder',
      detail: error instanceof Error ? error.message : String(error),
      buttons: ['OK'],
    });
  }
}

async function write<T>(keys: (string | symbol)[], run: () => Promise<T>) {
  if (closing || keys.some(key => writes.has(key)))
    throw new Error('Wait for the current operation to finish.');
  for (const key of keys) writes.set(key, 'local');
  try {
    return await run();
  } finally {
    for (const key of keys) writes.delete(key);
    if (closing && writes.size === 0) setTimeout(() => void Utils.quit(), 0);
  }
}

async function changeWorkspace(update: Update) {
  if (workspace.error) throw new Error(workspace.error);
  const next: Workspace = { ...workspace };
  let removed: string[] = [];
  if ('add' in update) {
    const paths = await Utils.openFileDialog({
      canChooseDirectory: true,
      canChooseFiles: false,
      allowsMultipleSelection: true,
    });
    const roots = new Set(next.repos);
    const failed: string[] = [];
    for (const path of paths.filter(Boolean)) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- Launch one Git process at a time for a multi-folder selection.
        roots.add(await findRoot(path));
      } catch {
        failed.push(path);
      }
    }
    if (failed.length > 0)
      await Utils.showMessageBox({
        type: 'warning',
        title: 'GitIDK',
        message: 'Could not open these folders as Git repositories',
        detail: failed.join('\n'),
        buttons: ['OK'],
      });
    next.repos = [...roots];
  } else if ('remove' in update) {
    removed = update.remove;
    const targets = new Set(removed);
    next.repos = next.repos.filter(r => !targets.has(r));
  } else if ('toggle' in update) {
    next.view = { ...next.view, [update.toggle]: !next.view[update.toggle] };
  } else if ('fontSize' in update) {
    next.fontSize = diffFontSize(update.fontSize);
    if (next.fontSize === workspace.fontSize) return workspace;
  } else if (Number.isFinite(update.width)) next.width = clampSidebar(update.width);
  await saveWorkspace(next);
  workspace = next;
  for (const root of removed) stopWatching(root);
  if ('toggle' in update && update.toggle !== 'collapse_unchanged') menuActions = menu();
  return workspace;
}

async function confirm(label: string, message: string, cancel = 'Cancel') {
  const { response } = await Utils.showMessageBox({
    type: 'warning',
    title: 'GitIDK',
    message,
    buttons: [cancel, label],
    cancelId: 0,
    defaultId: 0,
  });
  return response === 1;
}

let activeSave: Promise<void> | null = null;
let staleSave: { root: string; path: string; handled: boolean } | null = null;
let discardPrompt: Promise<boolean> | null = null;
let guardingUnsaved = false;

async function mayDiscard(autoStale = false) {
  if (discardPrompt) return await discardPrompt;
  if (!unsaved) return true;
  const sameStale =
    staleSave && staleSave.root === unsaved.root && staleSave.path === unsaved.path
      ? staleSave
      : null;
  if (autoStale && sameStale?.handled) return false;
  const useStale = autoStale || (!!sameStale && !sameStale.handled);
  const name = singleLineLabel(unsaved.path);
  const lead = useStale ? `${name} changed on disk.` : `${name} has unsaved edits.`;
  discardPrompt = confirm('Discard edits', `${lead} Discard your edits?`, 'Keep editing');
  try {
    const discarded = await discardPrompt;
    if (discarded) {
      unsaved = null;
      staleSave = null;
    } else if (sameStale) {
      sameStale.handled = true;
    }
    return discarded;
  } finally {
    discardPrompt = null;
  }
}

function guardUnsaved(event: unknown) {
  if (!unsaved && !activeSave) return false;
  if (typeof event === 'object' && event !== null && 'response' in event)
    event.response = { allow: false };
  if (guardingUnsaved) return true;
  guardingUnsaved = true;
  void (async () => {
    try {
      if (activeSave) await activeSave;
      if (!unsaved) {
        Utils.quit();
        return;
      }
      const discarded = await mayDiscard();
      if (discarded) Utils.quit();
      else closing = false;
    } finally {
      guardingUnsaved = false;
    }
  })();
  return true;
}

function perform(action: Action) {
  const root = registered('target' in action ? action.target.root : action.root);
  if (action.kind === 'save') {
    const { promise: done, resolve: settle } = Promise.withResolvers<void>();
    activeSave = done;
    staleSave = null;
    return write([root], async () => {
      await pathReady;
      const result = await save(action);
      if (result?.stale)
        staleSave = { root: action.target.root, path: action.target.file.path, handled: false };
      else if (unsaved?.root === action.target.root && unsaved.path === action.target.file.path)
        unsaved = null;
      return result;
    }).finally(() => {
      if (activeSave === done) activeSave = null;
      settle();
    });
  }
  return write([root], async () => {
    await pathReady;
    if (action.kind !== 'discard' && action.kind !== 'discardTracked')
      return await edit(
        action,
        () => {
          writes.set(root, 'transfer');
        },
        confirm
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
      update: update => {
        const removed = 'remove' in update ? update.remove : [];
        if (!Array.isArray(removed)) throw new Error('Invalid repository list');
        return write([settings, ...removed], () => changeWorkspace(update));
      },
      status: root =>
        scan(() => {
          registered(root);
          if (!watchers.has(root)) {
            const close = observe(
              root,
              () => void rpc.send.changed(root),
              () => stopWatching(root)
            );
            if (close) watchers.set(root, close);
          }
          // The first check can start before the shell PATH with its Git filters is known.
          if (Bun.peek.status(pathReady) !== 'pending') return status(root);
          return status(root).catch(async () => {
            await pathReady;
            return await status(root);
          });
        }),
      branches: root => branchChoices(registered(root)),
      reviewPush: ({ root, revision }) => reviewPush(registered(root), revision),
      history: ({ root, revision }) => history(registered(root), revision),
      historyPage: ({ root, history: snapshot, filter, offset, search }) =>
        historyPage(registered(root), snapshot, filter, offset, search),
      details: ({ root, oid }) => details(registered(root), oid),
      lastCommit: ({ root, revision }) => lastCommit(registered(root), revision),
      copyHash: async ({ root, short }) => {
        Utils.clipboardWriteText(await commitHash(registered(root), short));
      },
      patch: target => {
        registered(target.root);
        return patch(target);
      },
      editableText: ({ root, path }) => editableText(registered(root), path),
      markdownImages: request => {
        registered(request.root);
        return readMarkdownImages(request);
      },
      edit: perform,
      mayDiscard: stale => mayDiscard(stale),
      installedApps,
      open: target => {
        registered(target.root);
        return open(target);
      },
    },
    messages: {
      copy: Utils.clipboardWriteText,
      openExternal: value => {
        const url = externalURL(value);
        if (url) Utils.openExternal(url);
      },
      quit: () => {
        Utils.quit();
      },
      unsaved: next => {
        unsaved = next;
        staleSave = null;
      },
    },
  },
});
Electrobun.events.on('before-quit', (event: { response: { allow: boolean } }) => {
  if (guardUnsaved(event)) return;
  if (writes.size > 0 && (!closing || [...writes.values()].includes('local')))
    event.response = { allow: false };
  closing = true;
});
let menuActions = menu();
Electrobun.events.on('application-menu-clicked', ({ data }: { data: { action: string } }) => {
  const action = menuActions.find(name => name === data.action);
  if (!action) return;
  if (action === 'github') Utils.openExternal('https://github.com/hu553in/gitidk');
  else if (action === 'revealSettings') void revealSettings();
  else rpc.send.command(action);
});
const area = Screen.getPrimaryDisplay().workArea;
const width = Math.max(windowMinWidth, Math.min(1480, area.width - 56));
const height = Math.max(windowMinHeight, Math.min(960, area.height - 56));
const window = new BrowserWindow({
  title: 'GitIDK',
  titleBarStyle: 'hiddenInset',
  trafficLightOffset: { x: 5, y: 11 },
  rpc,
  url: 'views://main/index.html',
  frame: {
    width,
    height,
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + Math.round((area.height - height) / 2),
  },
});
window.on('will-close', event => void guardUnsaved(event));
const native = dlopen(import.meta.dir + '/window.dylib', {
  configureWindow: { args: ['ptr', 'double', 'double'], returns: 'void' },
});
native.symbols.configureWindow(window.ptr, windowMinWidth, windowMinHeight);
