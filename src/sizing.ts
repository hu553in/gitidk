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
