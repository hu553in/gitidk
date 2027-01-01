import {
  Add01Icon,
  AppleFinderIcon,
  ArrowRight01Icon,
  CloudDownloadIcon,
  CodeIcon,
  Copy01Icon,
  Download01Icon,
  Edit02Icon,
  FolderRemoveIcon,
  GitCommitIcon,
  HistoryIcon,
  MoreHorizontalIcon,
  RefreshIcon,
  TerminalIcon,
  Undo02Icon,
  Upload01Icon,
  VisualStudioCodeIcon,
} from '@hugeicons/core-free-icons';
import { useQuery } from '@tanstack/react-query';
import {
  createMenuController,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from '@ui-sdk/react/menu';
import { memo } from 'react';

import { labels } from '../labels';
import { type OpenTarget, type Status, type Terminal, trackedDiscardCandidate } from '../model';
import { api, message, refresh, send } from './api';
import { type Glyph, Icon } from './controls';
import type { RepositoryDialog } from './HistoryDialog';
import { type Callbacks, useOperations } from './operations';
import { batchBlocked, leaf, parent, rev } from './state';

type Subject = { group: string } | { root: string; path?: string; folder?: true };

export const menuController = createMenuController<Subject>();

export const More = memo(function MoreActions(target: Subject) {
  const label =
    'More actions for ' + ('group' in target ? target.group : target.path || leaf(target.root));
  return (
    <MenuTrigger className='tool' payload={target} title={label} aria-label={label}>
      <Icon icon={MoreHorizontalIcon} />
    </MenuTrigger>
  );
});

function CopyMenu({
  icon,
  label,
  options,
  disabled = false,
}: {
  icon: Glyph;
  label: string;
  options: [string, () => void][];
  disabled?: boolean;
}) {
  return (
    <MenuSub>
      <MenuSubTrigger disabled={disabled}>
        <Icon icon={icon} />
        <span className='flex-1'>{label}</span>
        <Icon icon={ArrowRight01Icon} size={14} />
      </MenuSubTrigger>
      <MenuSubContent className='actions-menu'>
        {options.map(([name, copy]) => (
          <MenuItem key={name} onSelect={copy}>
            {name}
          </MenuItem>
        ))}
      </MenuSubContent>
    </MenuSub>
  );
}

type Props = {
  show: (dialog: RepositoryDialog) => void;
  repos: string[];
  statusFor: (root: string) => Status | undefined;
  remove: (roots: string[]) => void;
  notify: (message: string) => void;
  callbacks: Callbacks;
};

export function ActionsMenu({ repos, statusFor, remove, notify, callbacks, show }: Props) {
  const { data: apps = [] } = useQuery({
    queryKey: ['installedApps'],
    queryFn: () => api.installedApps(),
  });
  const editors = apps.filter(name => name !== 'Rex');
  const terminals: Terminal[] = apps.includes('Rex') ? ['Terminal', 'Rex'] : ['Terminal'];
  function terminalItems(open: (app: Terminal) => void) {
    return terminals.map(app => (
      <MenuItem key={app} onSelect={() => open(app)}>
        <Icon icon={TerminalIcon} />
        Open in {app}
      </MenuItem>
    ));
  }
  return (
    <MenuContent<Subject> className='actions-menu' align='end' sideOffset={4}>
      {({ payload }) => {
        if (!payload) return null;
        if ('group' in payload) {
          const roots = repos.filter(root => parent(root) === payload.group);
          const [first] = roots;
          if (!first) return null;
          const open = (app: Terminal) =>
            void api.open({ root: first, app, group: true }).then(
              () => notify(''),
              e => notify(message(e))
            );
          return (
            <>
              {terminalItems(open)}
              <MenuSeparator />
              <MenuItem onSelect={() => remove(roots)}>
                <Icon icon={FolderRemoveIcon} />
                Remove group from list ({roots.length})
              </MenuItem>
            </>
          );
        }
        const { root, path } = payload;
        const status = path ? undefined : statusFor(root);
        const settle = (request: Promise<void>) =>
          request.then(
            () => callbacks.notify(root, undefined),
            e => callbacks.notify(root, message(e))
          );
        const open = (app: OpenTarget['app']) => void settle(api.open({ root, path, app }));
        const copyHash = (short: boolean) => settle(api.copyHash({ root, short }));
        return (
          <>
            {!path && (
              <>
                <MenuItem
                  title='Check local changes without fetching'
                  onSelect={() => refresh(root)}
                >
                  <Icon icon={RefreshIcon} />
                  {labels.refreshRepo}
                </MenuItem>
                {status && (
                  <GitItems root={root} status={status} callbacks={callbacks} show={show} />
                )}
                <MenuSeparator />
              </>
            )}
            {editors.map(editor => (
              <MenuItem key={editor} onSelect={() => open(editor)}>
                <Icon icon={editor === 'VS Code' ? VisualStudioCodeIcon : CodeIcon} />
                Open in {editor}
              </MenuItem>
            ))}
            {(!path || payload.folder) && terminalItems(open)}
            <MenuItem onSelect={() => open('Finder')}>
              <Icon icon={AppleFinderIcon} />
              Reveal in Finder
            </MenuItem>
            <MenuSeparator />
            {path ? (
              <CopyMenu
                icon={Copy01Icon}
                label='Copy path'
                options={[
                  ['Relative to repository root', () => void send.copy(path)],
                  ['Absolute', () => void send.copy(root + '/' + path)],
                ]}
              />
            ) : (
              <MenuItem onSelect={() => void send.copy(root)}>
                <Icon icon={Copy01Icon} />
                Copy absolute path
              </MenuItem>
            )}
            {status && (
              <CopyMenu
                icon={GitCommitIcon}
                label='Copy commit hash'
                disabled={status.head === '(initial)'}
                options={[
                  ['Short', () => void copyHash(true)],
                  ['Full', () => void copyHash(false)],
                ]}
              />
            )}
            {!path && (
              <>
                <MenuSeparator />
                <MenuItem onSelect={() => remove([root])}>
                  <Icon icon={FolderRemoveIcon} />
                  Remove repository from list
                </MenuItem>
              </>
            )}
          </>
        );
      }}
    </MenuContent>
  );
}

function GitItems({
  root,
  status,
  callbacks,
  show,
}: Pick<Props, 'show' | 'callbacks'> & { root: string; status: Status }) {
  const { busy, run } = useOperations(root, status, callbacks);
  const revision = rev(status);
  const attached = status.head !== '(initial)' && status.branch !== null;
  const tracked = status.changes.filter(f => f.code !== '?');
  const mixed = tracked.length > 0 && tracked.length < status.changes.length;
  const ordinary = tracked.filter(trackedDiscardCandidate);
  return (
    <>
      <MenuItem onSelect={() => show({ root, status, mode: 'history' })}>
        <Icon icon={HistoryIcon} />
        Commit history…
      </MenuItem>
      {attached && (
        <>
          <MenuItem disabled={busy} onSelect={() => show({ root, status, mode: 'amend' })}>
            <Icon icon={Edit02Icon} />
            Edit last commit message…
          </MenuItem>
          <MenuItem disabled={busy} onSelect={() => run({ kind: 'undo', root, revision })}>
            <Icon icon={Undo02Icon} />
            Undo last commit…
          </MenuItem>
        </>
      )}
      {(mixed || ordinary.length > 0) && <MenuSeparator />}
      {mixed && (
        <MenuItem
          disabled={busy || batchBlocked(tracked)}
          onSelect={() =>
            run({ kind: 'files', root, revision, side: 'changes', all: true, files: tracked })
          }
        >
          <Icon icon={Add01Icon} />
          Stage tracked changes
        </MenuItem>
      )}
      {ordinary.length > 0 && (
        <MenuItem
          destructive
          disabled={busy}
          onSelect={() => run({ kind: 'discardTracked', root, revision, files: ordinary })}
        >
          <Icon icon={Undo02Icon} />
          Discard unstaged tracked changes…
        </MenuItem>
      )}
      <MenuSeparator />
      <MenuItem disabled={busy} onSelect={() => run({ kind: 'fetch', root, revision })}>
        <Icon icon={CloudDownloadIcon} />
        Fetch
      </MenuItem>
      <MenuItem
        disabled={busy || !status.upstream}
        title={
          status.upstream
            ? 'Pull from ' + status.upstream + ' (fast-forward only)'
            : labels.noUpstream
        }
        onSelect={() => run({ kind: 'pull', root, revision })}
      >
        <Icon icon={Download01Icon} />
        Pull (fast-forward only)
      </MenuItem>
      {attached && (status.behind ?? 0) > 0 && status.upstream?.endsWith('/' + status.branch) && (
        <MenuItem
          destructive
          disabled={busy}
          onSelect={() => show({ root, status, mode: 'force' })}
        >
          <Icon icon={Upload01Icon} />
          Force push (with lease)…
        </MenuItem>
      )}
    </>
  );
}
