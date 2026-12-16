// Synchronous GPU fatal-reason classifier kept tiny in `boot-shell` so `unsupported.ts`
// DOM rendering stays behind a lazy `import()` off cold boot (#6876, Refs #5374).

/** Why the game cannot run here (obs event `quality.unsupported`). */
export type UnsupportedReason = 'no-webgpu' | 'no-adapter' | 'device-lost';

/** Maps the render worker's `fatal` reason to one of ours; undefined for other failures. */
export function classifyFatal(reason: string): UnsupportedReason | undefined {
  if (typeof reason !== 'string') return undefined;
  if (/device lost|could not be recreated|DXGI_ERROR_DEVICE_(?:REMOVED|HUNG|RESET)/i.test(reason)) {
    return 'device-lost';
  }
  if (/no WebGPU adapter/i.test(reason)) return 'no-adapter';
  if (/WebGPU is not available/i.test(reason)) return 'no-webgpu';
  return undefined;
}
