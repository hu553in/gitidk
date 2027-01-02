import { expect } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { build } from 'vite';

import { git } from '../../src/git';
import type { Bridge, Command, View } from '../../src/model';
import type { HostMessage, HostReply } from './native';

type Method = keyof Bridge['bun']['requests'];
type Request = { type: 'request'; id: number; method: Method; params: unknown };
type Packet =
  | Request
  | { type: 'response'; id: number; success?: boolean; payload?: unknown; error?: string }
  | { type: 'message'; id: string; payload?: unknown }
  | { type: 'flush'; id: number };
type Hold = {
  matches: (request: Request) => boolean;
  held: () => void;
  requests: Request[];
};

const view: View = {
  hide_clean_repos: false,
  group_by_parent: false,
  file_tree: true,
  collapse_unchanged: false,
  wrap_lines: false,
  split_diff: false,
};

// The view sends RPC over the SDK's native bridge. Here a socket takes its place.
const bridge = `<script>{
  const socket = new WebSocket('ws://' + location.host + '/rpc');
  const open = new Promise(resolve => { socket.onopen = resolve; });
  addEventListener('error', event => console.error(event.message));
  addEventListener('unhandledrejection', event => console.error(String(event.reason)));
  window.__electrobun = {};
  window.__electrobunHostBridge = { postMessage: text => open.then(() => socket.send(text)) };
  socket.onmessage = ({ data }) => window.__electrobun.receiveMessageFromHost(JSON.parse(data));
}</script>`;

/** Builds the production view and the real main process with only its native modules replaced. */
export async function buildApp(dir: string) {
  await Promise.all([
    build({ logLevel: 'error', build: { outDir: join(dir, 'view') } }),
    Bun.build({
      entrypoints: [resolve('src/main.ts')],
      outdir: dir,
      // For the Bun target, the bundler does not let plugins replace bun:ffi.
      target: 'node',
      plugins: [
        {
          name: 'native',
          setup(bundler) {
            bundler.onResolve({ filter: /^(?:electrobun\/main|bun:ffi)$/u }, () => ({
              path: resolve('tests/ui/native.ts'),
            }));
          },
        },
      ],
    }),
  ]);
}

export const tempDir = async () => await realpath(await mkdtemp(join(tmpdir(), 'gitidk-ui-')));

export type Repo = {
  root: string;
  git: (...args: string[]) => Promise<string>;
  write: (name: string, data: string | string[] | Uint8Array) => Promise<number>;
};

export async function createRepo(root: string): Promise<Repo> {
  await mkdir(root, { recursive: true });
  await git(root, ['init', '-q', '-b', 'main']);
  await git(root, ['commit', '-q', '--allow-empty', '-m', 'Start']);
  return {
    root,
    git: async (...args) => (await git(root, args)).trimEnd(),
    write: (name, data) =>
      Bun.write(join(root, name), Array.isArray(data) ? data.join('\n') + '\n' : data),
  };
}

export async function launch(
  app: string,
  prepare: (
    setup: Repo & { home: string; hold: App['hold'] }
  ) => Promise<{ repos?: string[]; view?: Partial<View> } | void>
) {
  await using resources = new AsyncDisposableStack();
  const home = await tempDir();
  resources.defer(() => rm(home, { recursive: true, force: true }));
  const repo = await createRepo(join(home, 'Harbor'));
  const pending = new Set<number>();
  const direct = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  const flushes = new Map<number, () => void>();
  let directId = 1_000_000;
  const holds = new Set<Hold>();
  const dialogs: string[] = [];
  const dialogButtons: string[][] = [];
  const hostEvents = { quits: 0, closed: 0 };
  const ready = Promise.withResolvers<void>();
  let answer = 0;
  let socket: Bun.ServerWebSocket | undefined;
  const toPage = (packet: Packet) => socket?.send(JSON.stringify(packet));
  const toHost = (reply: HostReply) => host.send(reply);

  function forward(request: Request) {
    pending.add(request.id);
    toHost({ packet: request });
  }
  /** Keeps matching requests from Git until release. */
  function hold<M extends Method>(
    method: M,
    matches: (params: Bridge['bun']['requests'][M]['params']) => boolean = () => true
  ) {
    const { promise, resolve: held } = Promise.withResolvers<void>();
    const entry: Hold = {
      matches: request => request.method === method && matches(request.params as never),
      held,
      requests: [],
    };
    holds.add(entry);
    return {
      held: promise,
      release() {
        holds.delete(entry);
        for (const request of entry.requests) forward(request);
      },
    };
  }

  const options = (await prepare({ ...repo, home, hold })) ?? {};
  const settings = join(home, 'settings.json');
  await Bun.write(
    settings,
    JSON.stringify({ repos: options.repos ?? [repo.root], view: { ...view, ...options.view } })
  );

  const host = Bun.spawn([process.execPath, join(app, 'main.js')], {
    env: {
      ...process.env,
      HOME: home,
      ZDOTDIR: home,
      SHELL: '/bin/zsh',
      GITIDK_SETTINGS_PATH: settings,
    },
    stdio: ['ignore', 'inherit', 'inherit'],
    serialization: 'json',
    ipc(message: HostMessage) {
      if ('ready' in message) {
        ready.resolve();
        return;
      }
      if ('dialog' in message) {
        dialogs.push(message.dialog.message);
        dialogButtons.push(message.dialog.buttons);
        toHost({ response: answer });
        return;
      }
      if ('quit' in message) {
        hostEvents.quits++;
        return;
      }
      if ('closed' in message) {
        hostEvents.closed++;
        return;
      }
      const packet = message.packet as Packet;
      if (packet.type === 'response') {
        const waiter = direct.get(packet.id);
        if (waiter) {
          direct.delete(packet.id);
          if (packet.success === false) waiter.reject(new Error(packet.error ?? 'RPC error'));
          else waiter.resolve(packet.payload);
          return;
        }
        pending.delete(packet.id);
      }
      toPage(packet);
    },
  });
  resources.defer(async () => {
    host.kill();
    await host.exited;
  });
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request, self) {
      const { pathname } = new URL(request.url);
      if (pathname === '/rpc') return self.upgrade(request) ? undefined : new Response(null);
      if (pathname !== '/') return new Response(Bun.file(join(app, 'view', pathname)));
      const html = await Bun.file(join(app, 'view/index.html')).text();
      return new Response(html.replace('<head>', '<head>' + bridge), {
        headers: { 'content-type': 'text/html' },
      });
    },
    websocket: {
      open(connection) {
        socket = connection;
      },
      message(_, text) {
        const packet = JSON.parse(String(text)) as Packet;
        if (packet.type === 'flush') {
          flushes.get(packet.id)?.();
          flushes.delete(packet.id);
          return;
        }
        if (packet.type !== 'request') {
          toHost({ packet });
          return;
        }
        const match = [...holds].find(({ matches }) => matches(packet));
        if (!match) {
          forward(packet);
          return;
        }
        match.requests.push(packet);
        match.held();
      },
    },
  });
  resources.defer(() => server.stop(true));
  // The main process drops messages it receives before its window exists.
  await Promise.race([
    ready.promise,
    host.exited.then(code => {
      throw new Error(`The main process exited with code ${code}`);
    }),
  ]);
  const errors: unknown[] = [];
  resources.defer(() => {
    expect(errors).toEqual([]);
  });
  const page = resources.use(
    new Bun.WebView({
      width: 1500,
      height: 840,
      console: (type, ...args) => {
        if (type === 'error') errors.push(...args);
      },
    })
  );
  await page.navigate(server.url.href);

  const run = <A extends unknown[], T>(read: (...args: A) => T | Promise<T>, ...args: A) =>
    page.evaluate<T>(`(${read.toString()})(...${JSON.stringify(args)})`);

  /** Reads the page until the value fits or time runs out. */
  async function poll<A extends unknown[], T>(
    fits: (value: unknown) => boolean,
    read: (...args: A) => T,
    ...args: A
  ) {
    const deadline = Date.now() + 8000;
    let value = await run(read, ...args);
    while (!fits(value) && Date.now() < deadline) {
      await Bun.sleep(16);
      value = await run(read, ...args);
    }
    return value;
  }
  const shows = async <T>(read: () => T, expected: T) => {
    const value: unknown = await poll(current => Bun.deepEquals(current, expected), read);
    expect(value).toEqual(expected);
  };
  async function find<A extends unknown[], T>(read: (...args: A) => T | undefined, ...args: A) {
    const value = await poll(current => current !== undefined, read, ...args);
    if (value === undefined) throw new Error(`Nothing to read: ${read.toString()}`);
    return value;
  }

  /** Waits until every request has its reply and the page has painted the result. */
  async function settle() {
    for (let quiet = 0; quiet < 3; quiet = pending.size === 0 ? quiet + 1 : 0)
      await run(async () => {
        for (let frame = 0; frame < 2; frame++) {
          const { promise, resolve: painted } = Promise.withResolvers<number>();
          requestAnimationFrame(painted);
          await promise;
        }
      });
  }
  const command = (payload: Command) => toPage({ type: 'message', id: 'command', payload });

  await find(() => document.querySelector('.titlebar')?.tagName);
  const cleanup = resources.move();
  return {
    page,
    repo,
    home,
    dialogs,
    dialogButtons,
    hostEvents,
    run,
    shows,
    find,
    settle,
    confirmDialogs(yes = true) {
      answer = yes ? 1 : 0;
    },
    /** Flushes pending page-to-host messages before delivering the native host event. */
    async emit(event: 'before-quit' | 'will-close') {
      const id = ++directId;
      const { promise, resolve: flushed } = Promise.withResolvers<void>();
      flushes.set(id, flushed);
      await page.evaluate(
        `window.__electrobunHostBridge.postMessage(${JSON.stringify(JSON.stringify({ type: 'flush', id }))})`
      );
      await promise;
      toHost({ event });
    },
    call<M extends Method>(method: M, params: Bridge['bun']['requests'][M]['params']) {
      const id = ++directId;
      const { promise, resolve: done, reject } = Promise.withResolvers<unknown>();
      direct.set(id, { resolve: done, reject });
      toHost({ packet: { type: 'request', id, method, params } });
      return promise as Promise<Bridge['bun']['requests'][M]['response']>;
    },
    hold,
    command,
    async refresh() {
      command('refresh');
      await settle();
    },
    click: (selector: string) => page.click(selector, { timeout: 8000 }),
    /** Focuses a control and activates it from the keyboard. */
    async activate(selector: string) {
      await run(css => {
        document.querySelector<HTMLElement>(css)!.focus({ preventScroll: true });
      }, selector);
      await page.press('Space');
    },
    [Symbol.asyncDispose]: () => cleanup.disposeAsync(),
  };
}
export type App = Awaited<ReturnType<typeof launch>>;
