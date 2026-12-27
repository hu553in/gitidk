import { Electroview } from "electrobun/view";
import { QueryClient } from "@tanstack/react-query";
import type { Bridge, Command } from "../model";

export const client = new QueryClient({
  defaultOptions: {
    queries: {
      networkMode: "always",
      retry: false,
      staleTime: Infinity,
      refetchOnWindowFocus: false,
    },
    mutations: { networkMode: "always", retry: false },
  },
});
export const signals: {
  command?: (cmd: Command) => void;
} = {};
const rpc = Electroview.defineRPC<Bridge>({
  maxRequestTime: Infinity,
  handlers: {
    messages: {
      changed: (root) => {
        void refresh(root);
      },
      command: (cmd) => signals.command?.(cmd),
    },
  },
});
new Electroview({ rpc });
export const api = rpc.request;
export const send = rpc.send;
export const refresh = (root?: string) => {
  const queryKey = root ? ["git", root] : ["git"];
  void client.cancelQueries(
    { queryKey, type: "active", predicate: (q) => q.state.data === undefined },
    { silent: true },
  );
  return client.invalidateQueries({ queryKey });
};
export const statusQuery = (root: string) => ({
  queryKey: ["git", root, "status"],
  queryFn: () => api.status(root),
});
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
