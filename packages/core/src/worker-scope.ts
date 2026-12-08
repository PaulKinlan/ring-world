/**
 * The parts of a dedicated worker's global scope our worker entry points use. Packages
 * type-check with the DOM library, so worker code takes this instead of
 * DedicatedWorkerGlobalScope: `startRenderWorker(self as unknown as WorkerScope)`.
 */
/** What our messages transfer. Narrower than the DOM's Transferable so non-DOM runtimes can type-check core. */
export type TransferItem = ArrayBuffer | MessagePort | OffscreenCanvas;

export interface WorkerScope {
  postMessage(message: unknown, transfer?: TransferItem[]): void;
  addEventListener(type: 'message', listener: (ev: MessageEvent) => void): void;
  addEventListener(type: 'error', listener: (ev: ErrorEvent) => void): void;
  addEventListener(type: 'unhandledrejection', listener: (ev: PromiseRejectionEvent) => void): void;
  requestAnimationFrame?(cb: (t: number) => void): number;
  readonly crossOriginIsolated: boolean;
}
