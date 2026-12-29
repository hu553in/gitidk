import { HugeiconsIcon } from "@hugeicons/react";
import {
  Alert02Icon,
  Cancel01Icon,
  Copy01Icon,
  Undo02Icon,
  Delete02Icon,
  Add01Icon,
  MinusSignIcon,
  File01Icon,
  RepositoryIcon,
  FileCodeIcon,
  Settings01Icon,
  Image01Icon,
  ReactIcon,
  JavaScriptIcon,
  PythonIcon,
  Book01Icon,
  PaintBoardIcon,
  CommandLineIcon,
  SourceCodeIcon,
} from "@hugeicons/core-free-icons";
import type { ComponentProps } from "react";
import { labels } from "../labels";
import type { Side, Target } from "../model";
import { send } from "./api";
import { canDiscard, leaf } from "./state";
export type Glyph = ComponentProps<typeof HugeiconsIcon>["icon"];
export function Icon({ icon, size = 16, spin = false }: { icon: Glyph; size?: number; spin?: boolean }) {
  return (
    <HugeiconsIcon
      aria-hidden="true"
      size={size}
      icon={icon}
      strokeWidth={1.7}
      className={spin ? "animate-spin" : ""}
    />
  );
}
export function Tool({
  icon,
  label,
  spin,
  size,
  className = "",
  ...props
}: ComponentProps<"button"> & {
  icon: Glyph;
  label: string;
  spin?: boolean;
  size?: number;
}) {
  return (
    <button type="button" className={`tool ${className}`} aria-label={label} title={label} {...props}>
      <Icon icon={icon} size={size} spin={spin} />
    </button>
  );
}
export function Problem({ text, onClose }: { text: string; onClose?: () => void }) {
  return (
    <div className="problem" role="alert">
      <Icon icon={Alert02Icon} />
      <pre>{text}</pre>
      <Tool icon={Copy01Icon} label="Copy error" onClick={() => send.copy(text)} />
      {onClose && <Tool icon={Cancel01Icon} label="Dismiss error" onClick={onClose} />}
    </div>
  );
}
function fileStyle(name: string): [Glyph, string] {
  const ext = name.split(".").at(-1)?.toLowerCase();
  switch (ext) {
    case "ts":
    case "mts":
      return [FileCodeIcon, "#6eaff2"];
    case "tsx":
    case "jsx":
      return [ReactIcon, "#69cee6"];
    case "js":
    case "mjs":
    case "cjs":
      return [JavaScriptIcon, "#e4ca66"];
    case "md":
    case "mdx":
      return [Book01Icon, "#82b3e8"];
    case "css":
    case "scss":
    case "sass":
      return [PaintBoardIcon, "#cfa0eb"];
    case "jpg":
    case "jpeg":
    case "png":
    case "svg":
    case "webp":
    case "avif":
    case "gif":
      return [Image01Icon, "#b5a2e8"];
    case "json":
    case "yaml":
    case "toml":
    case "yml":
      return [Settings01Icon, "#dfbc77"];
    case "go":
    case "rs":
    case "html":
    case "java":
      return [SourceCodeIcon, ext === "go" ? "#6bc6da" : "#e79273"];
    case "py":
      return [PythonIcon, "#94bbfa"];
    case "sh":
    case "zsh":
      return [CommandLineIcon, "#80c89d"];
    default:
      return [File01Icon, "#989ea9"];
  }
}
export function FileIcon({ path }: { path: string }) {
  const [icon, color] = path.endsWith("/") ? [RepositoryIcon, "var(--muted)"] : fileStyle(leaf(path));
  return (
    <span style={{ color }} className="flex shrink-0">
      <Icon icon={icon} />
    </span>
  );
}
export type FileState = Side | "conflict";
export function StateMark({
  state,
  title,
  label,
  onClick,
}: {
  state: FileState;
  title: string;
  label?: string;
  onClick?: ComponentProps<"button">["onClick"];
}) {
  const props = { "data-state": state, title, "aria-label": title };
  const content = (
    <>
      {state !== "changes" && <Icon icon={state === "staged" ? Add01Icon : Alert02Icon} size={12} />}
      {label && <span>{label}</span>}
    </>
  );
  if (onClick)
    return (
      <button
        type="button"
        className="state-mark electrobun-webkit-app-region-no-drag"
        {...props}
        onClick={onClick}
      >
        {content}
      </button>
    );
  return (
    <span className="state-mark" role="img" {...props}>
      {content}
    </span>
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
}: {
  target: Target;
  actions: Actions;
  header?: boolean;
}) {
  const { file, side } = target;
  const stage = side === "changes";
  const label = stage ? "Stage" : "Unstage";
  const title = `${label} file`;
  const icon = stage ? Add01Icon : MinusSignIcon;
  const untracked = file.code === "?";
  const blocked = actions.busy || file.dirtyOnly || file.path.endsWith("/");
  return (
    <>
      {stage && !file.path.endsWith("/") && canDiscard(file) && (
        <Tool
          label={untracked ? labels.trash : labels.discard}
          icon={untracked ? Delete02Icon : Undo02Icon}
          className="destructive"
          disabled={blocked}
          onClick={() => actions.discard(target)}
        />
      )}
      {header ? (
        <button
          type="button"
          className="primary move"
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
