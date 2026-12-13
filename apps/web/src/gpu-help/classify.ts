// Lightweight WebGPU fatal reason classification & short note needed by `app.ts`
// (long help copy stays in `text.ts` behind the lazy `panel.ts` import, Refs #5374).

/** Why the renderer could not run, as `render.fatal` reports it in its `category` field. */
export type RenderFatalCategory = 'no-adapter' | 'device-create' | 'device-lost' | 'other';

export type GpuHelpPlatform =
  | 'linux'
  | 'windows'
  | 'mac'
  | 'chromeos'
  | 'android'
  | 'ios'
  | 'other';

export const GPU_HELP_PAGE = '/help/webgpu.html';
export const GPU_HELP_TITLE = "Your browser can't use the graphics card right now";
/** The short note in the boot message, shown at once and kept if the panel cannot load. */
export const GPU_HELP_NOTE = `${GPU_HELP_TITLE}. See ${GPU_HELP_PAGE} for how to fix it.`;

/**
 * Sorts the render worker's `fatal` reason. Only failures we recognise count as adapter or
 * device trouble: anything else (a bug of ours, say) stays `other` and keeps the plain error.
 * `adapter.requestDevice` rejects with the browser's own words, which name the call.
 */
export function classifyRenderFatal(reason: unknown): RenderFatalCategory {
  const text = typeof reason === 'string' ? reason : '';
  if (/device lost|could not be recreated|DXGI_ERROR_DEVICE_(?:REMOVED|HUNG|RESET)/i.test(text)) {
    return 'device-lost';
  }
  if (/no WebGPU adapter|WebGPU is not available/i.test(text)) return 'no-adapter';
  if (/no WebGPU device|requestDevice/i.test(text)) return 'device-create';
  return 'other';
}

/** True for the failures the troubleshooting panel is for. */
export function needsGpuHelp(category: RenderFatalCategory): boolean {
  return category === 'no-adapter' || category === 'device-create';
}

export function gpuHelpPlatform(userAgent: unknown): GpuHelpPlatform {
  const ua = typeof userAgent === 'string' ? userAgent : '';
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/CrOS/.test(ua)) return 'chromeos';
  if (/Windows/i.test(ua)) return 'windows';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'mac';
  if (/Linux|X11/i.test(ua)) return 'linux';
  return 'other';
}
