import { useState } from 'react';

import type { Fold, Side, Status } from '../model';
import { client, statusQuery } from './api';
import { folded, type Layout, layout, parent } from './state';

/** Which groups, repositories, sections and folders are open in the sidebar. */
export function useLayout() {
  const [panels, setPanels] = useState<Record<string, Layout>>({});
  const [closedGroups, setClosedGroups] = useState<Record<string, boolean>>({});
  const [closedFolders, setClosedFolders] = useState<ReadonlySet<string>>(new Set());
  const panel = (root: string) => panels[root] ?? folded;

  return {
    panel,
    closedGroups,
    closedFolders,
    toggleFolder: (key: string) => {
      setClosedFolders(previous => {
        const next = new Set(previous);
        if (!next.delete(key)) next.add(key);
        return next;
      });
    },
    toggleGroups: (groups: string[], closed: boolean) => {
      setClosedGroups(g => ({ ...g, ...Object.fromEntries(groups.map(key => [key, closed])) }));
    },
    toggle: (roots: string[], part: keyof Layout, open: boolean) => {
      setPanels(p => ({
        ...p,
        ...Object.fromEntries(roots.map(root => [root, { ...(p[root] ?? folded), [part]: open }])),
      }));
    },
    expand: (root: string, ...sides: Side[]) => {
      setClosedGroups(g => ({ ...g, [parent(root)]: false }));
      const open = Object.fromEntries(sides.map(side => [side, true]));
      setPanels(p => ({ ...p, [root]: { ...(p[root] ?? folded), ...open, open: true } }));
    },
    foldAll: (
      mode: Fold,
      repos: { root: string; isPending: boolean; status: Status | undefined }[]
    ) => {
      setClosedGroups({});
      const pending = { ...folded };
      setPanels(
        Object.fromEntries(
          repos.map(({ root, isPending, status }) => [
            root,
            isPending ? pending : layout(mode, status),
          ])
        )
      );
      for (const { root, isPending } of repos) {
        if (!isPending) continue;
        void client.query(statusQuery(root)).then(
          status =>
            setPanels(p => (p[root] === pending ? { ...p, [root]: layout(mode, status) } : p)),
          () => {}
        );
      }
    },
  };
}
