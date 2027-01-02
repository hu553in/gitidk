import {
  Add01Icon,
  Alert02Icon,
  Cancel01Icon,
  Copy01Icon,
  Delete02Icon,
  Edit02Icon,
  MinusSignIcon,
  RepositoryIcon,
  Undo02Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { createFileTreeIconResolver } from '@pierre/trees';
import { isComposing } from '@ui-sdk/core';
import {
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useState,
} from 'react';

import { labels } from '../labels';
import { type Side, type Target, trackedDiscardCandidate } from '../model';
import { send } from './api';
import { leaf, parent, singleLineLabel } from './state';
export type Glyph = ComponentProps<typeof HugeiconsIcon>['icon'];
export function Icon({
  icon,
  size = 16,
  spin = false,
}: {
  icon: Glyph;
  size?: number | undefined;
  spin?: boolean | undefined;
}) {
  return (
    <HugeiconsIcon
      aria-hidden='true'
      size={size}
      icon={icon}
      strokeWidth={1.7}
      className={spin ? 'animate-spin' : ''}
    />
  );
}
export function Tool({
  icon,
  label,
  spin,
  size,
  className = '',
  ...props
}: ComponentProps<'button'> & ComponentProps<typeof Icon> & { label: string }) {
  return (
    <button
      type='button'
      className={`tool ${className}`}
      aria-label={label}
      title={label}
      {...props}
    >
      <Icon icon={icon} size={size} spin={spin} />
    </button>
  );
}
export function messageShortcut(event: KeyboardEvent<HTMLTextAreaElement>) {
  if (
    event.key !== 'Enter' ||
    !event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey ||
    isComposing(event)
  )
    return false;
  event.preventDefault();
  return !event.repeat;
}

export function useDelayed(pending: boolean) {
  const [visible, setVisible] = useState(false);
  if (!pending && visible) setVisible(false);
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setVisible(true), 200);
    return () => clearTimeout(timer);
  }, [pending]);
  return pending && visible;
}

export function Loading({
  children,
  className = 'dialog-status',
}: {
  children: string;
  className?: string;
}) {
  const visible = useDelayed(true);
  return (
    <p role='status' className={visible ? className : undefined}>
      {visible && children}
    </p>
  );
}

export function Problem({ text, onClose }: { text: string; onClose?: (() => void) | undefined }) {
  return (
    <div className='problem' role='alert'>
      <Icon icon={Alert02Icon} />
      <pre>{text}</pre>
      <Tool icon={Copy01Icon} label='Copy error' onClick={() => void send.copy(text)} />
      {onClose && <Tool icon={Cancel01Icon} label='Dismiss error' onClick={onClose} />}
    </div>
  );
}
const { resolveIcon } = createFileTreeIconResolver('complete');
const defaultFile = resolveIcon('file-tree-icon-file', '');

export function FileIcon({ path }: { path: string }) {
  if (path.endsWith('/'))
    return (
      <span className='flex shrink-0 text-(--muted)'>
        <Icon icon={RepositoryIcon} />
      </span>
    );
  const icon = resolveIcon('file-tree-icon-file', path);
  // Trees 1.5 can return inherited properties for names like "constructor".
  const { name, token } = typeof icon.token === 'string' ? icon : defaultFile;
  return (
    <svg
      aria-hidden='true'
      className='shrink-0'
      width={16}
      height={16}
      style={{ color: `var(--trees-file-icon-color-${token}, var(--muted))` }}
    >
      <use href={`#${name}`} />
    </svg>
  );
}
export type FileState = Side | 'conflict';
const stateIcons: Partial<Record<FileState | 'editing', Glyph>> = {
  staged: Add01Icon,
  conflict: Alert02Icon,
  editing: Edit02Icon,
};
export function StateMark({
  state,
  title,
  label,
  onClick,
  disabled,
}: {
  state: FileState | 'editing';
  title: string;
  label?: string;
  onClick?: ComponentProps<'button'>['onClick'];
  disabled?: boolean;
}) {
  const props = { 'data-state': state, title, 'aria-label': title };
  const icon = stateIcons[state];
  const content = (
    <>
      {icon && <Icon icon={icon} size={12} />}
      {label && <span>{label}</span>}
    </>
  );
  if (onClick)
    return (
      <button
        type='button'
        className='state-mark electrobun-webkit-app-region-no-drag'
        {...props}
        onClick={onClick}
        disabled={disabled}
      >
        {content}
      </button>
    );
  return (
    <span className='state-mark' role='img' {...props}>
      {content}
    </span>
  );
}
export function FileHeader({
  root,
  path,
  mark,
  close,
  closeDisabled = false,
  children,
}: {
  root: string;
  path: string;
  mark: ComponentProps<typeof StateMark>;
  close: () => void;
  closeDisabled?: boolean;
  children: ReactNode;
}) {
  return (
    <header className='file-header electrobun-webkit-app-region-drag'>
      <FileIcon path={path} />
      <strong className='truncate' title={path}>
        {singleLineLabel(leaf(path))}
      </strong>
      <span className='crumb truncate' title={root}>
        {singleLineLabel([leaf(root), parent(path)].filter(Boolean).join(' / '))}
      </span>
      <StateMark {...mark} />
      <Tool
        className='electrobun-webkit-app-region-no-drag'
        icon={Cancel01Icon}
        label='Close diff'
        disabled={closeDisabled}
        onClick={close}
      />
      <div className='header-tools electrobun-webkit-app-region-no-drag'>{children}</div>
    </header>
  );
}
export type Actions = {
  busy: boolean;
  move: (target: Target) => void;
  discard: (target: Target) => void;
};
export function FileTools({
  target,
  actions,
  header = false,
  edit,
}: {
  target: Target;
  actions: Actions;
  header?: boolean;
  edit?: { reason?: string; start: () => void } | undefined;
}) {
  const { file, side } = target;
  const stage = side === 'changes';
  const label = stage ? 'Stage' : 'Unstage';
  const title = `${label} file`;
  const icon = stage ? Add01Icon : MinusSignIcon;
  const untracked = file.code === '?';
  const blocked = actions.busy || file.dirtyOnly || file.path.endsWith('/');
  return (
    <>
      {stage && !file.path.endsWith('/') && (untracked || trackedDiscardCandidate(file)) && (
        <Tool
          label={untracked ? labels.trash : labels.discard}
          icon={untracked ? Delete02Icon : Undo02Icon}
          className='destructive'
          disabled={blocked}
          onClick={() => actions.discard(target)}
        />
      )}
      {edit && (
        <Tool
          label='Edit file'
          title={edit.reason ?? 'Edit file'}
          icon={Edit02Icon}
          disabled={actions.busy || !!edit.reason}
          onClick={edit.start}
        />
      )}
      {header ? (
        <button
          type='button'
          className='primary move'
          title={title}
          disabled={blocked}
          onClick={() => actions.move(target)}
        >
          <Icon icon={icon} />
          {label}
        </button>
      ) : (
        <Tool label={title} icon={icon} disabled={blocked} onClick={() => actions.move(target)} />
      )}
    </>
  );
}
