import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { Command, CommandInput, CommandList, CommandItem } from "@ui-sdk/react/command";
import { GitBranchIcon, GitBranchPlusIcon, Search01Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import type { Status } from "../model";
import { api } from "./api";
import { Icon, Problem } from "./controls";
import { useOperations, type Callbacks } from "./operations";
import { leaf, rev, singleLineLabel } from "./state";

type Props = { root: string; status: Status; callbacks: Callbacks; close: () => void };

export function BranchDialog({ root, status, callbacks, close }: Props) {
  const [query, setQuery] = useState("");
  const branches = useQuery({
    queryKey: ["git", root, "branches"],
    queryFn: () => api.branches(root),
    gcTime: 0,
  });
  const { busy, run } = useOperations(root, status, callbacks);
  const revision = rev(status);
  const name = query.trim();
  const available = branches.isError ? undefined : branches.data;
  const exact = available?.includes(name);
  const choices = exact ? [name] : available;

  function switchTo(branch: string, create: boolean) {
    run({ kind: "switch", root, revision, branch, create }, { onSettled: close });
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogBackdrop className="backdrop" />
      <DialogContent className="palette" initialFocus="#branch-input">
        <DialogTitle className="sr-only">Switch branches in {leaf(root)}</DialogTitle>
        <Command filter="contains" onQueryChange={setQuery}>
          <div className="palette-search">
            <Icon icon={Search01Icon} />
            <CommandInput
              id="branch-input"
              aria-label="Find or create a local branch"
              placeholder="Find or create a local branch…"
            />
            <kbd>esc</kbd>
          </div>
          {branches.error && <Problem text={branches.error.message} />}
          {branches.isPending && <p className="hint">Loading branches…</p>}
          <CommandList className="commands">
            {choices?.map((branch) => (
              <CommandItem
                key={branch}
                value={branch}
                label={branch}
                disabled={busy || branch === status.branch}
                onSelect={() => switchTo(branch, false)}
              >
                <Icon icon={branch === status.branch ? Tick02Icon : GitBranchIcon} />
                <span className="truncate" title={branch}>
                  {singleLineLabel(branch)}
                </span>
              </CommandItem>
            ))}
            {name && available && !exact && (
              <CommandItem
                value="create branch"
                disabled={busy}
                label={name}
                onSelect={() => switchTo(name, true)}
              >
                <Icon icon={GitBranchPlusIcon} />
                <span className="truncate">Create and switch to “{singleLineLabel(name)}”</span>
              </CommandItem>
            )}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
