import {
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';

import type { Patch, Zoom } from '../model';
import { displayScale, imageScale, type ImageSide, initialImageView, zoomImage } from './diffView';

export function ZoomPill({
  pulse,
  reveal = false,
  value,
  comparison,
  reset,
  onReset,
}: {
  pulse: number;
  reveal?: boolean;
  value: string;
  comparison?: { side: ImageSide; dimensions: string } | undefined;
  reset: 'Fit' | 'Reset';
  onReset: () => void;
}) {
  const [expired, setExpired] = useState(0);
  useEffect(() => {
    if (!pulse) return;
    const timeout = setTimeout(() => setExpired(pulse), 1800);
    return () => clearTimeout(timeout);
  }, [pulse]);
  if (!pulse && !comparison) return null;
  return (
    <button
      type='button'
      className='zoom-pill'
      aria-label={
        comparison && `${reset} ${comparison.side} image, ${value}${comparison.dimensions}`
      }
      data-visible={reveal || pulse !== expired}
      onMouseDown={event => event.preventDefault()}
      onClick={onReset}
    >
      <span aria-live='polite' aria-atomic='true'>
        {value}
        {comparison && <span className='zoom-dimensions'>{comparison.dimensions}</span>}
      </span>
      <span>{reset}</span>
    </button>
  );
}

const sides = ['before', 'after'] as const;
export type ImageZoom = (input: Zoom | WheelEvent) => void;

function measure(box?: HTMLDivElement) {
  const image = box?.querySelector('img');
  if (
    !box ||
    !box.clientWidth ||
    !box.clientHeight ||
    !image ||
    !image.naturalWidth ||
    !image.naturalHeight
  )
    return;
  return {
    width: image.naturalWidth,
    height: image.naturalHeight,
    paneWidth: box.clientWidth,
    paneHeight: box.clientHeight,
  };
}

export function Images({
  images,
  path,
  oldPath,
  zoom,
  onError,
}: {
  images: NonNullable<Patch['images']>;
  path: string;
  oldPath: string | undefined;
  zoom: Ref<ImageZoom>;
  onError: () => void;
}) {
  const panes = useRef<Partial<Record<ImageSide, HTMLDivElement>>>({});
  const fractions = useRef({ before: { x: 0, y: 0 }, after: { x: 0, y: 0 } });
  const finish = useRef<Animation | undefined>(undefined);
  const [state, setState] = useState(() => initialImageView(images));
  const [sizes, setSizes] = useState<Partial<Record<ImageSide, ReturnType<typeof measure>>>>({});
  const [option, setOption] = useState(false);
  const [nearBottom, setNearBottom] = useState(false);

  const measurePanes = useCallback(() => {
    setSizes({ before: measure(panes.current.before), after: measure(panes.current.after) });
  }, []);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(measurePanes);
    for (const side of sides) {
      const element = panes.current[side];
      if (images[side] && element) observer.observe(element);
    }
    return () => {
      observer.disconnect();
      finish.current?.cancel();
    };
  }, [images, measurePanes]);
  useEffect(() => {
    const update = (event: KeyboardEvent) => setOption(event.altKey);
    const clear = () => {
      setOption(false);
      setNearBottom(false);
    };
    window.addEventListener('keydown', update);
    window.addEventListener('keyup', update);
    window.addEventListener('blur', clear);
    return () => {
      window.removeEventListener('keydown', update);
      window.removeEventListener('keyup', update);
      window.removeEventListener('blur', clear);
    };
  }, []);

  function layout(side: ImageSide) {
    const box = sizes[side];
    if (!box) return;
    const { width, height } = box;
    const fit = Math.min(1, box.paneWidth / width, box.paneHeight / height);
    const longest = Math.max(width, height);
    const scale = displayScale(state[side], fit, longest);
    return { width: width * scale, height: height * scale, fit, scale, longest };
  }

  function change(
    action: Zoom | number,
    side = state.active,
    pointer?: { clientX: number; clientY: number }
  ) {
    finish.current?.cancel();
    const view = layout(side);
    const box = panes.current[side];
    if (!view || !box) return;
    const image = box.querySelector('img')!;
    const bounds = image.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const viewport = box.getBoundingClientRect();
    const x = pointer ? pointer.clientX - viewport.left : box.clientWidth / 2;
    const y = pointer ? pointer.clientY - viewport.top : box.clientHeight / 2;
    const offset = fractions.current[side];
    const u = (viewport.left + x - bounds.left + offset.x) / bounds.width;
    const v = (viewport.top + y - bounds.top + offset.y) / bounds.height;
    flushSync(() => setState(current => zoomImage(current, action, view, side)));
    const resized = image.getBoundingClientRect();
    if (resized.width === bounds.width && resized.height === bounds.height) return;
    const left = u * resized.width - x;
    const top = v * resized.height - y;
    // WebKit truncates scroll offsets. Carry the fractions to prevent drift on small wheel events.
    offset.x = resized.width > box.clientWidth ? left - Math.round(left) : 0;
    offset.y = resized.height > box.clientHeight ? top - Math.round(top) : 0;
    box.scrollTo(Math.round(left), Math.round(top));
    if (typeof action !== 'number' || matchMedia('(prefers-reduced-motion: reduce)').matches)
      return;

    const end = image.getBoundingClientRect();
    const delta = Math.max(bounds.width, bounds.height) / Math.max(end.width, end.height) - 1;
    if (!delta) return;
    const tail = Math.min(0.2, 0.04 / Math.abs(delta));
    const dx = (bounds.left - end.left) * tail;
    const dy = (bounds.top - end.top) * tail;
    const from = `translate(${dx}px, ${dy}px) scale(${1 + delta * tail})`;
    finish.current = image.animate(
      { transformOrigin: ['0 0', '0 0'], transform: [from, 'none'] },
      { duration: 55, easing: 'ease-out' }
    );
  }

  function sideOf(target: Node | null) {
    return sides.find(side => panes.current[side]?.parentElement?.contains(target));
  }

  useImperativeHandle(zoom, () => input => {
    if (typeof input === 'string') {
      change(input);
      return;
    }
    const target = input.target;
    if (!(target instanceof Node)) return;
    const side = sideOf(target);
    if (!side) return;
    input.preventDefault();
    const step = input.deltaY < 0 ? 'zoomIn' : 'zoomOut';
    change(input.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? input.deltaY : step, side, input);
  });

  const paired = !!(images.before && images.after);
  function pane(side: ImageSide) {
    const src = images[side];
    if (!src) return null;
    const view = layout(side);
    const size = sizes[side];
    const percent = view ? Math.max(1, Math.round(view.scale * 100)) + '%' : '';
    const dimensions = size ? ` · ${size.width} × ${size.height}` : '';
    const canZoom =
      view &&
      (option
        ? view.scale > view.fit
        : imageScale('zoomIn', view.scale, view.fit, view.longest) !== view.scale);
    const alt = side === 'before' ? 'Before, ' + (oldPath ?? path) : 'After, ' + path;
    const activate = () => {
      if (state.active === side) return;
      finish.current?.cancel();
      if (sideOf(document.activeElement) === state.active)
        panes.current[side]?.querySelector('button')?.focus({ preventScroll: true });
      setState(current => ({ ...current, active: side }));
    };
    return (
      <div
        key={side}
        className='relative flex min-w-0 flex-1 py-4'
        onFocus={activate}
        onPointerDown={activate}
        onWheelCapture={activate}
      >
        <div
          className='image-pane'
          ref={node => {
            if (node) panes.current[side] = node;
            else delete panes.current[side];
          }}
        >
          <button
            type='button'
            style={{ cursor: canZoom ? (option ? 'zoom-out' : 'zoom-in') : 'default' }}
            aria-current={paired ? state.active === side : undefined}
            aria-label={[alt, percent + dimensions, 'click to zoom in, Option-click to zoom out']
              .filter(Boolean)
              .join(', ')}
            onClick={event =>
              change(event.altKey ? 'zoomOut' : 'zoomIn', side, event.detail ? event : undefined)
            }
          >
            <img
              src={src}
              alt={alt}
              draggable={false}
              onLoad={({ currentTarget }) => {
                if (!currentTarget.naturalWidth || !currentTarget.naturalHeight) onError();
                else measurePanes();
              }}
              onError={onError}
              style={view && { width: view.width, height: view.height }}
            />
          </button>
        </div>
        {view && (
          <ZoomPill
            pulse={state.pulse[side]}
            reveal={nearBottom && (paired || view.scale > view.fit)}
            value={paired ? percent : percent + dimensions}
            comparison={paired ? { side, dimensions } : undefined}
            reset='Fit'
            onReset={() => change('resetZoom', side)}
          />
        )}
      </div>
    );
  }
  return (
    <div
      className='flex min-h-0 flex-1 gap-4 px-4'
      onMouseMove={event => {
        setOption(event.altKey);
        setNearBottom(event.currentTarget.getBoundingClientRect().bottom - event.clientY <= 72);
      }}
      onMouseLeave={() => setNearBottom(false)}
    >
      {sides.map(pane)}
    </div>
  );
}
