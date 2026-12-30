import {
  ArrowExpand01Icon,
  ArrowShrink01Icon,
  Book01Icon,
  Cancel01Icon,
  FilterIcon,
  Folder01Icon,
  FolderAddIcon,
  FolderTreeIcon,
  Image01Icon,
  Layers01Icon,
  Layout2ColumnIcon,
  LineWrapDisableIcon,
  LineWrapIcon,
  ListViewIcon,
  RefreshCcwIcon,
  RefreshIcon,
  Search01Icon,
  SourceCodeIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from '@hugeicons/core-free-icons';
import {
  Command as Menu,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from '@ui-sdk/react/command';
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from '@ui-sdk/react/dialog';

import { labels } from '../labels';
import type { Command, Fold, View } from '../model';
import { type Glyph, Icon } from './controls';

export const folds: { value: Fold; short: string; label: string; icon: Glyph }[] = [
  { value: 'all', short: 'All', label: labels.expandAll, icon: ArrowExpand01Icon },
  { value: 'unstaged', short: 'Unstaged', label: labels.expandUnstaged, icon: FilterIcon },
  { value: 'none', short: 'None', label: labels.collapseAll, icon: ArrowShrink01Icon },
];

export type ViewerMode = {
  zoom: boolean;
  preview: { kind: 'SVG' | 'Markdown'; source: boolean } | undefined;
};
export type PaletteCommand = Command | 'preview';
const shortcuts: Partial<Record<PaletteCommand, string>> = {
  add: '⌘O',
  refresh: '⌘R',
  quit: '⌘Q',
  zoomIn: '⌘+',
  zoomOut: '⌘−',
  resetZoom: '⌘0',
};

export function Palette({
  open,
  setOpen,
  execute,
  view,
  viewerMode,
}: {
  open: boolean;
  setOpen: (v: boolean) => void;
  execute: (cmd: PaletteCommand) => void;
  view: View;
  viewerMode: ViewerMode | undefined;
}) {
  const items: { value: PaletteCommand; label: string; icon: Glyph; keywords: string[] }[] = [
    { value: 'add', label: labels.add, icon: FolderAddIcon, keywords: ['добавить', 'открыть'] },
    {
      value: 'refresh',
      label: labels.refresh,
      icon: RefreshIcon,
      keywords: ['refresh', 'обновить'],
    },
    ...folds.map(({ short, value, label, icon }) => ({ value, label, icon, keywords: [short] })),
    {
      value: 'hide_clean_repos',
      label: view.hide_clean_repos ? labels.showClean : labels.hideClean,
      icon: Layers01Icon,
      keywords: ['clean', 'чистые'],
    },
    {
      value: 'group_by_parent',
      label: view.group_by_parent ? labels.ungroup : labels.group,
      icon: Folder01Icon,
      keywords: [view.group_by_parent ? 'ungroup' : 'group', 'группа', 'папка'],
    },
    {
      value: 'file_tree',
      label: view.file_tree ? labels.list : labels.tree,
      icon: view.file_tree ? ListViewIcon : FolderTreeIcon,
      keywords: ['tree', 'list', 'дерево', 'список'],
    },
    {
      value: 'wrap_lines',
      label: view.wrap_lines ? labels.scroll : labels.wrap,
      icon: view.wrap_lines ? LineWrapDisableIcon : LineWrapIcon,
      keywords: ['wrap', 'unwrap', 'scroll', 'перенос'],
    },
    {
      value: 'split_diff',
      label: view.split_diff ? labels.unified : labels.split,
      icon: view.split_diff ? ListViewIcon : Layout2ColumnIcon,
      keywords: ['split', 'side by side', 'unified', 'рядом'],
    },
  ];
  if (viewerMode?.zoom) {
    items.push(
      { value: 'zoomIn', label: labels.zoomIn, icon: ZoomInIcon, keywords: ['larger', 'font'] },
      { value: 'zoomOut', label: labels.zoomOut, icon: ZoomOutIcon, keywords: ['smaller', 'font'] },
      {
        value: 'resetZoom',
        label: labels.resetZoom,
        icon: RefreshCcwIcon,
        keywords: ['fit', 'font'],
      }
    );
  }
  if (viewerMode?.preview) {
    const { kind, source } = viewerMode.preview;
    items.unshift({
      value: 'preview',
      label: source ? `Preview ${kind}` : `Show ${kind} source`,
      icon: source ? (kind === 'SVG' ? Image01Icon : Book01Icon) : SourceCodeIcon,
      keywords: [kind === 'SVG' ? 'image' : 'md', 'preview', 'source'],
    });
  }
  items.push({ value: 'quit', label: labels.quit, icon: Cancel01Icon, keywords: ['выход'] });
  const commands = new Map<string, (typeof items)[number]>(items.map(item => [item.value, item]));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogBackdrop className='backdrop' />
      <DialogContent className='palette' initialFocus='#command-input'>
        <DialogTitle className='sr-only'>Commands</DialogTitle>
        <Menu
          className='flex min-h-0 flex-col'
          items={items}
          onAction={id => {
            const command = commands.get(id);
            if (!command) return;
            setOpen(false);
            execute(command.value);
          }}
        >
          <div className='palette-search'>
            <Icon icon={Search01Icon} />
            <CommandInput
              id='command-input'
              aria-label='Search commands'
              placeholder='Search commands…'
              spellCheck={false}
              autoCorrect='off'
            />
            <kbd>esc</kbd>
          </div>
          <CommandEmpty className='dialog-status'>No matching commands</CommandEmpty>
          <CommandList className='commands'>
            {({ items: matches }) =>
              matches.map(match => {
                if (typeof match === 'string' || 'type' in match) return null;
                const command = commands.get(match.value);
                if (!command) return null;
                const { icon, ...item } = command;
                return (
                  <CommandItem key={item.value} {...item}>
                    <Icon icon={icon} />
                    <span className='truncate'>{item.label}</span>
                    {shortcuts[item.value] && (
                      <kbd className='ml-auto'>{shortcuts[item.value]}</kbd>
                    )}
                  </CommandItem>
                );
              })
            }
          </CommandList>
        </Menu>
      </DialogContent>
    </Dialog>
  );
}
