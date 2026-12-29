import type { Zoom } from "./model";

export const sidebarMin = 284;
export const sidebarMax = 720;
export const dividerWidth = 1;
export const diffMin = 355;
export const splitDiffMin = 2 * diffMin;
export const windowMinWidth = sidebarMin + dividerWidth + diffMin;
export const windowMinHeight = 420;

export function clampSidebar(width: number, space = Infinity) {
  return Math.max(sidebarMin, Math.min(width, sidebarMax, space - diffMin));
}

export const defaultFontSize = 12.5;

export function diffFontSize(size: number = defaultFontSize, zoom: Zoom | number = 0) {
  if (!Number.isFinite(size) || zoom === "resetZoom") return defaultFontSize;
  const step = typeof zoom === "number" ? zoom : zoom === "zoomIn" ? 1 : -1;
  return Math.min(24.5, Math.max(10.5, Math.round(size - 0.5) + 0.5 + step));
}
