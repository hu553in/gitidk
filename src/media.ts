export const maxMarkdownImages = 16;
export const maxPixels = 9_000_000;
export const rasterImage = /\.(png|jpe?g|webp|avif|gif)$/iu;

export function isSvg(path: string) {
  return path.toLowerCase().endsWith('.svg');
}

export function localImagePath(reference: string) {
  try {
    const name = decodeURIComponent(reference.replace(/[?#].*$/su, ''));
    if (/^(?:\/|[A-Za-z][A-Za-z\d+.-]*:)|\\/u.test(name)) return;
    if (rasterImage.test(name) || isSvg(name)) return name;
  } catch {
    return undefined;
  }
}

export function externalURL(value: string) {
  if (typeof value !== 'string' || /\p{Cc}/u.test(value)) return;
  if (!/^(?:https?:\/\/|mailto:)[^/\\\s]/iu.test(value)) return;
  try {
    return new URL(value).href;
  } catch {
    return undefined;
  }
}
