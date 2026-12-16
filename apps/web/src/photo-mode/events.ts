// Lightweight event names & payload types shared between Photo Mode and Vista Hunts (#5019, #6645).
// Kept free of `postcard/compose.ts` and `postcard/worker-capture.ts` so `vista-hunts/boot.ts`
// never pulls PNG encoding or worker frame capture onto the cold-boot main thread.
import type { RingPos, RingSpec } from '@arcward/core';

/**
 * Cancellable document event dispatched just before Photo Mode captures and composes a postcard
 * (#5019). Listeners can inspect the camera pose/time, push Canvas 2D decorators into `decorators`
 * (drawn over the frame before the address caption), optionally override `filename`, or call
 * `event.preventDefault()` to cancel the export.
 */
export const PHOTO_BEFORE_COMPOSE_EVENT = 'arcward:photo-before-compose';

/** Document event dispatched after Photo Mode finishes saving a postcard PNG (#5019). */
export const PHOTO_SAVED_EVENT = 'arcward:photo-saved';

/** Canvas 2D callback invoked over the captured frame before the address caption is drawn. */
export type PhotoPostcardDecorator = (
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
) => void | Promise<void>;

export interface PhotoBeforeComposeDetail {
  readonly spec: RingSpec;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly timeS: number;
  readonly dayFraction?: number;
  /** Mutable list of Canvas 2D decorators drawn in order over the frame before captioning. */
  readonly decorators: PhotoPostcardDecorator[];
  /** Optional download filename override (e.g. a vista hunt's `arcward-vista-...png`). */
  filename?: string;
}
