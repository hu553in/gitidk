import {
  GitBranchIcon,
  GitBranchPlusIcon,
  Search01Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons';
import { useQuery } from '@tanstack/react-query';
import {
  Command,
  CommandInput,
  CommandItem,
  CommandList,
  CommandStatus,
} from '@ui-sdk/react/command';
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from '@ui-sdk/react/dialog';
import { useState } from 'react';

import type { Status } from '../model';
import { api } from './api';
import { Icon, Problem, useDelayed } from './controls';
import { type Callbacks, useOperations } from './operations';
import { leaf, rev, singleLineLabel } from './state';

type Props = { root: string; status: Status; callbacks: Callbacks; close: () => void };

export function BranchDialog({ root, status, callbacks, close }: Props) {
  const [query, setQuery] = useState('');
  const branches = useQuery({
    queryKey: ['git', root, 'branches'],
    queryFn: () => api.branches(root),
    gcTime: 0,
  });
  const { busy, pending, run, error, dismissError } = useOperations(
    root,
    status,
    callbacks,
    'dialog'
  );
  const loading = useDelayed(branches.isPending);
  const revision = rev(status);
  const name = query.trim();
  const available = branches.isError ? undefined : branches.data?.names;
  const exact = available?.includes(name);
  const names =
    available && exact ? [name, ...available.filter(branch => branch !== name)] : (available ?? []);
  const items = names.map(branch => ({
    value: branch,
    label: branch,
    disabled: busy || (branch === status.branch && branch !== name),
  }));
  const create = !!(available && name && !exact);
  if (create) items.push({ value: name, label: name, disabled: busy });

  function switchTo(branch: string, isNew: boolean) {
    if (!isNew && branch === status.branch) {
      close();
      return;
    }
    run({ kind: 'switch', root, revision, branch, create: isNew }, { onSuccess: close });
  }

  return (
    <Dialog
      open
      dismissible={!pending}
      onOpenChange={open => {
        if (!open) close();
      }}
    >
      <DialogBackdrop className='backdrop' />
      <DialogContent className='palette' initialFocus='#branch-input'>
        <DialogTitle className='sr-only'>Switch branches in {leaf(root)}</DialogTitle>
        <Command
          className='flex min-h-0 flex-col'
          items={items}
          filter='contains'
          query={query}
          onQueryChange={(value, details) => {
            if (pending) {
              details.cancel();
              return;
            }
            if (error) dismissError();
            setQuery(value);
          }}
        >
          <div className='palette-search'>
            <Icon icon={Search01Icon} />
            <CommandInput
              id='branch-input'
              aria-label='Find or create a local branch'
              placeholder='Find or create a local branch…'
              readOnly={pending}
              spellCheck={false}
              autoCorrect='off'
            />
            <kbd>esc</kbd>
          </div>
          {error && <Problem text={error.message} onClose={dismissError} />}
          {branches.error && <Problem text={branches.error.message} />}
          <CommandStatus className='dialog-status'>
            {({ count }) => {
              if (loading) return 'Loading branches…';
              if (error || !available || count > (create ? 1 : 0)) return null;
              return available.length > 0 ? 'No matching local branches' : 'No local branches';
            }}
          </CommandStatus>
          <CommandList className='commands'>
            {({ items: matches }) =>
              matches.map(item => {
                if (typeof item === 'string' || 'type' in item) return null;
                const branch = item.label;
                const isNew = create && branch === name;
                const current = !isNew && branch === status.branch;
                const label = singleLineLabel(branch);
                return (
                  <CommandItem key={item.value} {...item} onSelect={() => switchTo(branch, isNew)}>
                    <Icon icon={isNew ? GitBranchPlusIcon : current ? Tick02Icon : GitBranchIcon} />
                    <span className='truncate' title={label}>
                      {isNew ? `Create and switch to “${label}”` : label}
                    </span>
                    {(current || branch === branches.data?.previous) && (
                      <span className='branch-note'>{current ? 'Current' : 'Previous'}</span>
                    )}
                  </CommandItem>
                );
              })
            }
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
