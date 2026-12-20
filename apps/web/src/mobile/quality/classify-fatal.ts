// Synchronous GPU fatal-reason classifier kept tiny in `boot-shell` so `unsupported.ts`
// DOM rendering stays behind a lazy `import()` off cold boot (#6876, Refs #5374).

/** Why the game cannot run here (obs event `quality.unsupported`). */
export type UnsupportedReason =
  | 'no-webgpu'
  | 'worker-unavailable'
  | 'no-adapter'
  | 'adapter-request'
  | 'device-create'
  | 'canvas-context'
  | 'device-lost';

/** Maps the render worker's `fatal` reason to one of ours; undefined for other failures. */
export function classifyFatal(reason: string): UnsupportedReason | undefined {
  if (typeof reason !== 'string') return undefined;
  if (/device lost|could not be recreated|DXGI_ERROR_DEVICE_(?:REMOVED|HUNG|RESET)/i.test(reason)) {
    return 'device-lost';
  }
  // Only the renderer's explicit null sentinel proves the adapter request returned null.
  if (reason === 'no WebGPU adapter') return 'no-adapter';
  if (/WebGPU is not available in this worker/i.test(reason)) return 'worker-unavailable';
  if (/\brequestAdapter\b/i.test(reason)) return 'adapter-request';
  if (/no WebGPU device|\brequestDevice\b/i.test(reason)) return 'device-create';
  if (
    /canvas has no webgpu context|GPUCanvasContext.*configure|configure.*GPUCanvasContext/i.test(
      reason,
    )
  )
    return 'canvas-context';
  if (/WebGPU is not available/i.test(reason)) return 'no-webgpu';
  return undefined;
}
