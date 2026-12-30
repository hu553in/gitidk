import githubDark from '@pierre/highlights/themes/github-dark';
import { createHighlightsPlugin } from '@pierre/words/highlights';
import { createHtmlRenderer, defaultUrlTransform } from '@pierre/words/html';

import { externalURL, localImagePath, maxMarkdownImages, maxPixels } from '../media';

const code = createHighlightsPlugin({ theme: githubDark });

function render(text: string, idPrefix: string, highlight: boolean) {
  const content = document.createElement('template');
  const renderer = createHtmlRenderer({
    idPrefix,
    math: false,
    controls: false,
    lineNumbers: false,
    ...(highlight && { plugins: { code } }),
    // Words drops images with rejected URLs. A fragment keeps the alt even when we omit the address.
    urlTransform: url => '#' + (defaultUrlTransform(url) ?? (url.startsWith('//') ? url : '')),
  });
  try {
    const { html } = renderer.render(text, false);
    if (html.length > 1024 * 1024) throw new Error();
    content.innerHTML = html;
  } finally {
    renderer.dispose();
  }
  const body = content.content;
  if (body.querySelectorAll('*').length > 12_000) throw new Error('Too many Markdown elements.');
  return body;
}

export type LocalImage = { image: HTMLImageElement; reference: string };

function modified(event: MouseEvent | KeyboardEvent) {
  return event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
}

export function renderDocument(
  target: HTMLElement,
  text: string,
  idPrefix: string,
  open: (url: string) => void
) {
  let body: DocumentFragment;
  try {
    body = render(text, idPrefix, true);
  } catch {
    body = render(text, idPrefix, false);
  }
  const local: LocalImage[] = [];
  const remote: { image: HTMLImageElement; url: string }[] = [];
  for (const node of body.querySelectorAll<HTMLImageElement | HTMLAnchorElement>('img, a')) {
    if (Object.hasOwn(node.dataset, 'footnoteBackref')) {
      node.remove();
      continue;
    }
    const source = (node.getAttribute('src') ?? node.getAttribute('href') ?? '').slice(1);
    const image = node instanceof HTMLImageElement ? node : undefined;
    const url = externalURL(image && source.startsWith('//') ? 'https:' + source : source);
    if (node instanceof HTMLAnchorElement && url && !Object.hasOwn(node.dataset, 'footnoteRef')) {
      node.removeAttribute('href');
      node.role = 'link';
      node.tabIndex = 0;
      node.title = url;
      if (!node.textContent?.trim() && !node.querySelector('img')) node.textContent = url;
      node.addEventListener('click', event => {
        if (modified(event)) return;
        const selection = window.getSelection();
        if (event.detail && selection?.type === 'Range' && selection.containsNode(node, true))
          return;
        open(url);
      });
      node.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.repeat || event.isComposing || modified(event)) return;
        event.preventDefault();
        open(url);
      });
      continue;
    }
    const label = body.ownerDocument.createElement('span');
    if (image) {
      const alt = node.getAttribute('alt');
      label.textContent = alt ? 'Image · ' + alt : 'Image';
    } else label.append(...node.childNodes);
    if (
      source &&
      source !== label.textContent &&
      source !== 'mailto:' + label.textContent &&
      !Object.hasOwn(node.dataset, 'footnoteRef')
    ) {
      const address = body.ownerDocument.createElement('small');
      address.textContent = ' (' + source + ')';
      label.append(address);
    }
    node.replaceWith(label);
    if (!image || !source || local.length + remote.length >= maxMarkdownImages) continue;
    if (url?.startsWith('https:')) remote.push({ image, url });
    else if (localImagePath(source)) local.push({ image, reference: source });
    else continue;
    image.removeAttribute('src');
    if (label.closest('a')) image.removeAttribute('title');
    image.decoding = 'async';
    image.draggable = false;
    image.setAttribute('referrerpolicy', 'no-referrer');
    image.addEventListener('error', () => image.removeAttribute('src'));
    image.addEventListener('load', () => {
      const pixels = image.naturalWidth * image.naturalHeight;
      if (!pixels || pixels > maxPixels) image.removeAttribute('src');
    });
    label.before(image);
  }
  if (!body.textContent?.trim() && !body.querySelector('hr, li, pre, table'))
    body.replaceChildren(text.trim() ? 'No visible Markdown.' : 'Empty file.');
  target.replaceChildren(body);
  for (const { image, url } of remote) image.src = url;
  return local;
}
