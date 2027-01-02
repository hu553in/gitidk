import { type CSSProperties, type RefObject, useLayoutEffect, useMemo, useState } from 'react';

import type { Zoom } from '../model';
import { defaultFontSize } from '../sizing';
import { fontZoomGesture, zoomBlocked, zoomShortcut } from './diffView';
import type { ImageZoom } from './Images';
import type { ViewerMode } from './Palette';

export type Viewer = {
  zoom: ((action: Zoom) => void) | undefined;
  preview: ViewerMode['preview'];
  toggle: (() => void) | undefined;
};

export function useCodeSize(fontSize: number, displaySize = fontSize) {
  const lineHeight = Math.max(19, Math.round((fontSize * 21) / defaultFontSize));
  const itemMetrics = useMemo(() => ({ lineHeight }), [lineHeight]);
  const style: CSSProperties & Record<`--diffs-${string}`, string> = {
    '--diffs-font-size': `${displaySize}px`,
    '--diffs-line-height': `${lineHeight}px`,
  };
  return { itemMetrics, style };
}

/** Zooms the pane from the keyboard, the wheel, the menu and the palette. */
export function useZoom({
  viewer,
  target,
  zoomFont,
  setViewer,
  pending = false,
  imageZoom,
  preview,
  source = true,
  toggle,
}: {
  viewer: RefObject<HTMLDivElement | null>;
  target: 'image' | 'text' | undefined;
  zoomFont: (action: Zoom | number) => void;
  setViewer: (viewer?: Viewer) => void;
  pending?: boolean;
  imageZoom?: RefObject<ImageZoom | null>;
  preview?: 'SVG' | 'Markdown' | undefined;
  source?: boolean;
  toggle?: () => void;
}) {
  const [notice, setNotice] = useState<{ source: boolean; pulse: number }>();
  if (notice && (target !== 'text' || notice.source !== source)) setNotice(undefined);
  const zoom = useMemo(() => {
    const font = fontZoomGesture();
    return (input: Zoom | WheelEvent) => {
      if (target === 'image') return imageZoom?.current?.(input);
      const action = font(input);
      if (action === 0) return;
      zoomFont(action);
      setNotice(prev => ({ source, pulse: (prev?.pulse ?? 0) + 1 }));
    };
  }, [target, zoomFont, source, imageZoom]);

  useLayoutEffect(() => {
    if (pending || (!target && !preview)) return;
    const pane = viewer.current!;
    setViewer({
      zoom: target ? zoom : undefined,
      preview: preview && { kind: preview, source },
      toggle: preview && toggle,
    });
    function key(event: KeyboardEvent) {
      const action = zoomShortcut(event);
      if (!action || zoomBlocked()) return;
      event.preventDefault();
      zoom(action);
    }
    function wheel(event: WheelEvent) {
      if (
        !event.metaKey ||
        event.altKey ||
        event.ctrlKey ||
        !event.cancelable ||
        event.defaultPrevented ||
        !event.deltaY ||
        Math.abs(event.deltaX) > Math.abs(event.deltaY) ||
        zoomBlocked(event)
      )
        return;
      if (target === 'text') event.preventDefault();
      zoom(event);
    }
    if (target) {
      window.addEventListener('keydown', key);
      pane.addEventListener('wheel', wheel, { passive: false, capture: true });
    }
    return () => {
      setViewer(undefined);
      window.removeEventListener('keydown', key);
      pane.removeEventListener('wheel', wheel, true);
    };
  }, [pending, target, preview, source, setViewer, zoom, viewer, toggle]);
  return { zoom, pulse: notice?.pulse };
}
