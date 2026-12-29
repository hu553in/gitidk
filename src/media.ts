export const maxMarkdownImages = 16;
export const maxPixels = 9_000_000;
export const rasterImage = /\.(png|jpe?g|webp|avif|gif)$/i;

export function localImagePath(reference: string) {
  try {
    const name = decodeURIComponent(reference.split(/[?#]/, 1)[0]);
    if (/^(?:\/|[a-z][a-z\d+.-]*:)|\\/i.test(name)) return;
    if (rasterImage.test(name) || /\.svg$/i.test(name)) return name;
  } catch {
    return;
  }
}

export function externalURL(value: string) {
  if (typeof value !== "string" || /\p{Cc}/u.test(value)) return;
  if (!/^(?:https?:\/\/|mailto:)[^/\\\s]/i.test(value)) return;
  try {
    return new URL(value).href;
  } catch {
    return;
  }
}
