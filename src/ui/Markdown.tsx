import { useQuery } from '@tanstack/react-query';
import { useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { FileVersions, MarkdownImages, Target } from '../model';
import { api, send } from './api';
import type { LocalImage } from './markdownBody';
import { singleLineLabel } from './state';

type PageProps = Omit<MarkdownImages, 'references'> & {
  renamed: boolean;
  text: string;
  onError: () => void;
};

function Page({ root, source, path, renamed, text, onError }: PageProps) {
  const name = { HEAD: 'HEAD', index: 'Index', working: 'Working tree' }[source];
  const label = renamed ? name + ' · ' + path : name;
  const id = useId();
  const body = useRef<HTMLDivElement>(null);
  const [local, setLocal] = useState<LocalImage[]>([]);
  const reportError = useEffectEvent(onError);
  const { data: markdown, isError } = useQuery({
    queryKey: ['markdown'],
    queryFn: () => import('./markdownBody'),
  });
  useLayoutEffect(() => {
    if (isError) {
      reportError();
      return;
    }
    if (!markdown) return;
    try {
      setLocal(
        markdown.renderDocument(body.current!, text, id, url => void send.openExternal(url))
      );
    } catch {
      reportError();
    }
  }, [text, id, markdown, isError]);

  const references = useMemo(() => [...new Set(local.map(({ reference }) => reference))], [local]);
  const images = useQuery({
    queryKey: ['git', root, 'markdownImages', source, path, references],
    queryFn: () => api.markdownImages({ root, source, path, references }),
    enabled: references.length > 0,
    gcTime: 0,
  });
  useLayoutEffect(() => {
    for (const { image, reference } of local) {
      const url = images.isError ? undefined : images.data?.[references.indexOf(reference)];
      if (!url) image.removeAttribute('src');
      else if (image.getAttribute('src') !== url) image.setAttribute('src', url);
    }
  }, [local, references, images.data, images.isError]);

  return (
    <article aria-label={label}>
      <header title={label}>{singleLineLabel(label)}</header>
      <div ref={body} data-markdown='root' />
    </article>
  );
}

export function Markdown({
  versions: { before, after },
  target: { root, side, file },
  onError,
}: {
  versions: FileVersions;
  target: Target;
  onError: () => void;
}) {
  const staged = side === 'staged';
  const props = { root, renamed: !!file.oldPath, onError };
  return (
    <>
      {before !== undefined && (
        <Page
          {...props}
          source={staged ? 'HEAD' : 'index'}
          path={file.oldPath ?? file.path}
          text={before}
        />
      )}
      {after !== undefined && (
        <Page {...props} source={staged ? 'index' : 'working'} path={file.path} text={after} />
      )}
    </>
  );
}
