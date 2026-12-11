// The two ways the game's canvas is configured (docs/design/42-hdr-sky.md).
//
// How the browser reads the numbers (WebGPU, "Color Spaces and Encoding" and
// GPUCanvasConfiguration; read 2026-12-11): a canvas texture holds values *encoded* in
// `colorSpace`, whatever the format. Every predefined colour space "is defined over an
// extended range", so in a float format a value above 1 is that space's own transfer
// curve continued past white, not linear light. With the default tone mapping
// (`standard`) the browser restricts the result to the screen's standard range; with
// `toneMapping: { mode: 'extended' }` it may show it brighter than white on a screen with
// headroom. A browser that does not implement tone mapping leaves the member out of what
// `getConfiguration()` returns, which is the specified way to detect it.
import type { OutputRange } from '@arcward/core';

/** Format of the extended canvas: the only float format a canvas context accepts. */
export const EXTENDED_CANVAS_FORMAT: GPUTextureFormat = 'rgba16float';
/** Colour space of the extended canvas. Colours stay inside sRGB for now (choice H4). */
export const EXTENDED_CANVAS_COLOR_SPACE: PredefinedColorSpace = 'display-p3';

/**
 * The configure() argument for one range. For `standard` this is, key for key, the object
 * the renderer has always passed: nothing may be added to it.
 */
export function canvasConfiguration(
  device: GPUDevice,
  range: OutputRange,
  standardFormat: GPUTextureFormat,
  usage: GPUTextureUsageFlags,
): GPUCanvasConfiguration {
  if (range === 'extended') {
    return {
      device,
      format: EXTENDED_CANVAS_FORMAT,
      alphaMode: 'opaque',
      usage,
      colorSpace: EXTENDED_CANVAS_COLOR_SPACE,
      toneMapping: { mode: 'extended' },
    };
  }
  return { device, format: standardFormat, alphaMode: 'opaque', usage };
}

/** True if the context kept an extended configuration (read back, never assumed). */
export function keptExtended(context: GPUCanvasContext): boolean {
  const read = (context as { getConfiguration?: () => GPUCanvasConfiguration | null })
    .getConfiguration;
  if (typeof read !== 'function') return false;
  try {
    const kept = read.call(context);
    return (
      kept?.toneMapping?.mode === 'extended' &&
      kept.format === EXTENDED_CANVAS_FORMAT &&
      kept.colorSpace === EXTENDED_CANVAS_COLOR_SPACE
    );
  } catch {
    return false;
  }
}

/** Gauge: 0 while the canvas is standard, 1 while it is extended. */
export const OUTPUT_RANGE_METRIC = 'render.output.range';
