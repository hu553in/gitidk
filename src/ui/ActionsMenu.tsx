import { memo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  createMenuController,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
} from "@ui-sdk/react/menu";
import {
  AppleFinderIcon,
  ArrowRight01Icon,
  CloudDownloadIcon,
  CodeIcon,
  Copy01Icon,
  Download01Icon,
  FolderRemoveIcon,
  GitCommitIcon,
  MoreHorizontalIcon,
  RefreshIcon,
  TerminalIcon,
  VisualStudioCodeIcon,
} from "@hugeicons/core-free-icons";
import type { OpenTarget, Status, Terminal } from "../model";
import { labels } from "../labels";
import { api, message, refresh, send } from "./api";
import { Icon, type Glyph } from "./controls";
import { useOperations, type Callbacks } from "./operations";
import { leaf, parent, rev } from "./state";

type Subject = { group: string } | { root: string; path?: string; folder?: true };

export const menuController = createMenuController<Subject>();

export const More = memo(function More(target: Subject) {
  const label = "More actions for " + ("group" in target ? target.group : target.path || leaf(target.root));
  return (
    <MenuTrigger className="tool" payload={target} title={label} aria-label={label}>
      <Icon icon={MoreHorizontalIcon} />
    </MenuTrigger>
  );
});

function CopyMenu({
  icon,
  label,
  options,
  disabled,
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
        <span className="flex-1">{label}</span>
        <Icon icon={ArrowRight01Icon} size={14} />
      </MenuSubTrigger>
      <MenuSubContent className="actions-menu">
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
  repos: string[];
  statusFor: (root: string) => Status | undefined;
  remove: (roots: string[]) => void;
  notify: (message: string) => void;
  callbacks: Callbacks;
};

export function ActionsMenu({ repos, statusFor, remove, notify, callbacks }: Props) {
  const { data: apps = [] } = useQuery({ queryKey: ["installedApps"], queryFn: () => api.installedApps() });
  const editors = apps.filter((name) => name !== "Rex");
  const terminals: Terminal[] = apps.includes("Rex") ? ["Terminal", "Rex"] : ["Terminal"];
  function terminalItems(open: (app: Terminal) => void) {
    return terminals.map((app) => (
      <MenuItem key={app} onSelect={() => open(app)}>
        <Icon icon={TerminalIcon} />
        Open in {app}
      </MenuItem>
    ));
  }
  return (
    <MenuContent<Subject> className="actions-menu" align="end" sideOffset={4}>
      {({ payload }) => {
        if (!payload) return null;
        if ("group" in payload) {
          const roots = repos.filter((root) => parent(root) === payload.group);
          if (!roots.length) return null;
          const open = (app: Terminal) =>
            api.open({ root: roots[0], app, group: true }).catch((e) => notify(message(e)));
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
        const status = !path && statusFor(root);
        const report = (e: unknown) => callbacks.notify(root, message(e));
        const open = (app: OpenTarget["app"]) => api.open({ root, path, app }).catch(report);
        const copyHash = (short: boolean) => api.copyHash({ root, short }).catch(report);
        return (
          <>
            {!path && (
              <>
                <MenuItem title="Check local changes without fetching" onSelect={() => refresh(root)}>
                  <Icon icon={RefreshIcon} />
                  {labels.refreshRepo}
                </MenuItem>
                {status && <GitItems root={root} status={status} callbacks={callbacks} />}
                <MenuSeparator />
              </>
            )}
            {editors.map((editor) => (
              <MenuItem key={editor} onSelect={() => open(editor)}>
                <Icon icon={editor === "VS Code" ? VisualStudioCodeIcon : CodeIcon} />
                Open in {editor}
              </MenuItem>
            ))}
            {(!path || payload.folder) && terminalItems(open)}
            <MenuItem onSelect={() => open("Finder")}>
              <Icon icon={AppleFinderIcon} />
              Reveal in Finder
            </MenuItem>
            <MenuSeparator />
            {path ? (
              <CopyMenu
                icon={Copy01Icon}
                label="Copy path"
                options={[
                  ["Relative to repository root", () => send.copy(path)],
                  ["Absolute", () => send.copy(root + "/" + path)],
                ]}
              />
            ) : (
              <MenuItem onSelect={() => send.copy(root)}>
                <Icon icon={Copy01Icon} />
                Copy absolute path
              </MenuItem>
            )}
            {status && (
              <CopyMenu
                icon={GitCommitIcon}
                label="Copy commit hash"
                disabled={status.head === "(initial)"}
                options={[
                  ["Short", () => copyHash(true)],
                  ["Full", () => copyHash(false)],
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

function GitItems({ root, status, callbacks }: { root: string; status: Status; callbacks: Callbacks }) {
  const { busy, run } = useOperations(root, status, callbacks);
  const revision = rev(status);
  return (
    <>
      <MenuItem disabled={busy} onSelect={() => run({ kind: "fetch", root, revision })}>
        <Icon icon={CloudDownloadIcon} />
        Fetch
      </MenuItem>
      <MenuItem
        disabled={busy || !status.upstream}
        title={status.upstream ? "Pull from " + status.upstream + " (fast-forward only)" : labels.noUpstream}
        onSelect={() => run({ kind: "pull", root, revision })}
      >
        <Icon icon={Download01Icon} />
        Pull (fast-forward only)
      </MenuItem>
    </>
  );
}
