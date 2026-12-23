import { type QualityPreset, scaledCanvasSizeForPreset } from '../quality.ts';

/** Calls `fn` with the capped offscreen canvas size and DPR now and on every resize. */
export function watchSize(
  canvas: HTMLCanvasElement,
  readDpr: () => number,
  useDeviceBox: boolean,
  getPreset: () => QualityPreset,
  fn: (width: number, height: number, dpr: number) => void,
): { stop(): void; emit(): void } {
  let lastCssWidth = 0;
  let lastCssHeight = 0;
  let lastBox: { readonly inlineSize: number; readonly blockSize: number } | undefined;
  let observed = false;

  const emit = (): void => {
    const css = observed
      ? { width: lastCssWidth, height: lastCssHeight }
      : canvas.getBoundingClientRect();
    if (css.width <= 0 || css.height <= 0) return;
    const { width, height, dpr } = scaledCanvasSizeForPreset(
      css.width,
      css.height,
      readDpr(),
      getPreset(),
      observed && useDeviceBox ? lastBox : undefined,
    );
    fn(width, height, dpr);
  };

  if (typeof ResizeObserver !== 'function') {
    return { stop: () => {}, emit };
  }
  const ro = new ResizeObserver((entries) => {
    const e = entries[entries.length - 1];
    if (!e) return;
    observed = true;
    lastCssWidth = e.contentRect.width;
    lastCssHeight = e.contentRect.height;
    const box = e.devicePixelContentBoxSize?.[0];
    lastBox = box ? { inlineSize: box.inlineSize, blockSize: box.blockSize } : undefined;
    emit();
  });
  try {
    ro.observe(canvas, { box: 'device-pixel-content-box' });
  } catch {
    try {
      ro.observe(canvas);
    } catch {
      // Ignore observe errors on synthetic canvas stubs.
    }
  }
  return {
    stop: () => {
      try {
        ro.disconnect();
      } catch {
        // Ignore disconnect errors on torn-down observers.
      }
    },
    emit,
  };
}
