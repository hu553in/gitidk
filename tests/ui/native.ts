import { defineElectrobunRPC } from '../../.hutch/devkit/api/shared/rpc';

// Replaces electrobun/main and bun:ffi in the bundled main process. Everything else is the app's code.
export type HostMessage =
  | { ready: true }
  | { packet: unknown }
  | { dialog: { message: string; buttons: string[] } }
  | { quit: true }
  | { closed: true };
export type HostReply =
  { packet: unknown } | { response: number } | { event: 'before-quit' | 'will-close' };

const send = (message: HostMessage) => process.send!(message);
process.on('disconnect', () => process.exit());

type EventHandler = (event: { response: { allow: boolean } }) => void;
const appEvents = new Map<string, EventHandler[]>();
const windowEvents = new Map<string, EventHandler[]>();

function emit(listeners: Map<string, EventHandler[]>, name: string) {
  const event = { response: { allow: true } };
  for (const handler of listeners.get(name) ?? []) handler(event);
  return event.response.allow;
}

process.on('message', (reply: HostReply) => {
  if (!('event' in reply)) return;
  if (reply.event === 'before-quit') {
    Utils.quit();
  } else if (emit(windowEvents, 'will-close')) {
    send({ closed: true });
  }
});

export default {
  events: {
    on(name: string, handler: EventHandler) {
      const list = appEvents.get(name) ?? [];
      list.push(handler);
      appEvents.set(name, list);
    },
  },
};
export const ApplicationMenu = { setApplicationMenu() {} };
export const BrowserView = {
  defineRPC: (config: Parameters<typeof defineElectrobunRPC>[1]) =>
    defineElectrobunRPC('bun', config),
};
type Transport = {
  send: (packet: unknown) => void;
  registerHandler: (handler: (packet: unknown) => void) => void;
};
export class BrowserWindow {
  ptr = null;

  constructor({ rpc }: { rpc: { setTransport: (transport: Transport) => void } }) {
    rpc.setTransport({
      send: packet => {
        send({ packet });
      },
      registerHandler: handler => {
        process.on('message', (reply: HostReply) => {
          if ('packet' in reply) handler(reply.packet);
        });
      },
    });
    send({ ready: true });
  }

  on(name: string, handler: EventHandler) {
    const list = windowEvents.get(name) ?? [];
    list.push(handler);
    windowEvents.set(name, list);
  }
}
export const Screen = {
  getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1500, height: 900 } }),
};
export const Utils = {
  showMessageBox: async (dialog: { message: string; buttons: string[] }) => {
    const { promise, resolve } = Promise.withResolvers<{ response: number }>();
    function answer(reply: HostReply) {
      if (!('response' in reply)) return;
      process.off('message', answer);
      resolve(reply);
    }
    process.on('message', answer);
    send({ dialog });
    return await promise;
  },
  quit() {
    if (emit(appEvents, 'before-quit')) send({ quit: true });
  },
};
export const dlopen = () => ({ symbols: { configureWindow() {} } });
