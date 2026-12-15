// Per-plan sidekick scene capture with fail-closed hiding of other players' authored content
// (Design 39 §§4, 9.1, decision 2026-12-11-sidekick-sees-a-picture; #4871).
// Reuses Renderer.captureOneShot(), clamps long edge to 256..512 px stepped by quality tier,
// and encodes tightly packed RGBA8 readback bytes to verified image/webp bytes.
import {
  type MainToRender,
  PROTOCOL_VERSION,
  type Quality,
  type QualityPreset,
  type RenderToMain,
} from '@arcward/core';
import { obs } from '@arcward/obs';

export { createGuardedCapture } from './visibility.ts';

export const SIDEKICK_CAPTURE_MIN_DIM = 256;
export const SIDEKICK_CAPTURE_MAX_DIM = 512;
const DEFAULT_WEBP_QUALITY = 0.82;

/** Every other-player authored category that must be excluded before draw when hiding others. */
export const SIDEKICK_HIDDEN_CATEGORIES = ['builds', 'markings', 'cairns', 'avatars'] as const;
export type SidekickAuthoredCategory = (typeof SIDEKICK_HIDDEN_CATEGORIES)[number];

export type CaptureForSidekickMessage = Extract<MainToRender, { type: 'captureForSidekick' }>;
export type SidekickCaptureReply = Extract<RenderToMain, { type: 'sidekickCapture' }>;

export interface SidekickVisibilityGuard {
  /** Categories guaranteed to be suppressed before the capture pass renders. */
  readonly coveredCategories: readonly SidekickAuthoredCategory[];
  /**
   * Suppresses other players' authored builds, markings, cairns, and avatars prior to rendering
   * (including shadows, reflections, and temporal history). Returns a synchronous restore callback
   * executed unconditionally in `finally`. Must throw if isolation cannot be guaranteed.
   */
  hideOthers(): () => void;
}

export interface SidekickCaptureHost {
  readonly flags: ReadonlySet<string>;
  readonly quality: Quality;
  readonly preset?: QualityPreset;
  readonly captureOneShot: (opts: { scale: 1; maxDim: number }) => Promise<{
    readonly width: number;
    readonly height: number;
    readonly rgba: Uint8Array<ArrayBuffer>;
  }>;
  readonly visibilityGuard?: SidekickVisibilityGuard;
  readonly encodeWebp?: (
    rgba: Uint8Array<ArrayBuffer>,
    width: number,
    height: number,
    quality?: number,
  ) => Promise<ArrayBuffer>;
  readonly webpQuality?: number;
}

export interface SidekickCaptureMetrics {
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
  readonly readbackMs: number;
  readonly encodeMs: number;
  readonly totalMs: number;
}

export interface SidekickCaptureResult {
  readonly reply: SidekickCaptureReply;
  readonly transfer: [ArrayBuffer];
  readonly metrics: SidekickCaptureMetrics;
}

/**
 * Resolves the bounded capture long-edge (256..512 px) stepped down by quality tier:
 * - `low` (laptop): 256 px
 * - `medium`: 384 px
 * - `high` / `ultra` (hero): 512 px
 */
export function resolveSidekickCaptureMaxDim(
  quality: Quality,
  preset?: QualityPreset,
  requestedMaxDim?: number,
): number {
  let tierCap: number;
  if (preset === 'low') tierCap = 256;
  else if (preset === 'medium') tierCap = 384;
  else if (preset === 'high' || preset === 'ultra') tierCap = 512;
  else tierCap = quality === 'low' ? 256 : 512;

  if (typeof requestedMaxDim !== 'number' || !Number.isFinite(requestedMaxDim)) {
    return tierCap;
  }
  const rounded = Math.floor(requestedMaxDim);
  return Math.max(SIDEKICK_CAPTURE_MIN_DIM, Math.min(tierCap, rounded));
}

/** Verifies the 12-byte RIFF....WEBP container header so non-WebP fallback bytes fail closed. */
export function isValidWebpBytes(input: ArrayBuffer | Uint8Array): boolean {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 12) return false;
  return (
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  );
}

/**
 * Encodes tightly packed RGBA8 readback bytes to `image/webp` using a worker-safe `OffscreenCanvas`
 * (or `HTMLCanvasElement` fallback on main thread) and verifies both MIME type and RIFF/WEBP header.
 */
export async function encodeRgbaToWebp(
  rgba: Uint8Array<ArrayBuffer>,
  width: number,
  height: number,
  quality: number = DEFAULT_WEBP_QUALITY,
): Promise<ArrayBuffer> {
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) {
    throw new RangeError(`sidekick capture dimensions must be positive (${width}x${height})`);
  }
  const expectedBytes = width * height * 4;
  if (rgba.byteLength !== expectedBytes) {
    throw new RangeError(
      `sidekick capture RGBA byte length mismatch (${rgba.byteLength} !== ${expectedBytes})`,
    );
  }
  const clampedQ = Number.isFinite(quality)
    ? Math.max(0.1, Math.min(1, quality))
    : DEFAULT_WEBP_QUALITY;
  const clampedPixels = new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  const imageData = new ImageData(clampedPixels, width, height);

  let blob: Blob | null = null;
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('sidekick capture failed to acquire 2D OffscreenCanvas context');
    ctx.putImageData(imageData, 0, 0);
    blob = await canvas.convertToBlob({ type: 'image/webp', quality: clampedQ });
  } else if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('sidekick capture failed to acquire 2D canvas context');
    ctx.putImageData(imageData, 0, 0);
    blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/webp', clampedQ),
    );
  } else {
    throw new Error('sidekick capture WebP encoder unavailable in this runtime');
  }

  if (blob?.type !== 'image/webp') {
    throw new Error(`sidekick capture failed WebP MIME check (${blob?.type ?? 'null'})`);
  }
  const buf = await blob.arrayBuffer();
  if (!isValidWebpBytes(buf)) {
    throw new Error('sidekick capture produced invalid WebP bytes');
  }
  return buf;
}

function assertFullCategoryCoverage(
  guard: SidekickVisibilityGuard | undefined,
): SidekickVisibilityGuard {
  if (!guard || typeof guard.hideOthers !== 'function') {
    throw new Error('sidekick capture fail-closed: visibility guard required to hide others');
  }
  const covered = new Set(guard.coveredCategories);
  for (const cat of SIDEKICK_HIDDEN_CATEGORIES) {
    if (!covered.has(cat)) {
      throw new Error(`sidekick capture fail-closed: visibility guard missing category "${cat}"`);
    }
  }
  return guard;
}

/**
 * Creates a single-flight `captureForSidekick` handler bound to a renderer host.
 * Fails closed when `?flags=sidekick` is disabled, another capture is in flight,
 * `hideAuthoredBy: 'others'` lacks full pre-draw category isolation, or WebP encoding fails.
 */
export function createSidekickCaptureHandler(host: SidekickCaptureHost) {
  let active = false;

  return {
    get busy(): boolean {
      return active;
    },

    async handle(msg: CaptureForSidekickMessage): Promise<SidekickCaptureResult> {
      if (!host.flags.has('sidekick')) {
        throw new Error('sidekick capture rejected: sidekick flag is disabled');
      }
      if (msg.v !== PROTOCOL_VERSION || msg.type !== 'captureForSidekick') {
        throw new Error('sidekick capture rejected: invalid protocol message');
      }
      if (!Number.isSafeInteger(msg.id) || msg.id < 0) {
        throw new RangeError(`sidekick capture rejected: invalid request id (${String(msg.id)})`);
      }
      if (msg.hideAuthoredBy !== 'others' && msg.hideAuthoredBy !== 'none') {
        throw new RangeError('sidekick capture rejected: invalid hideAuthoredBy mode');
      }
      if (active) {
        throw new Error('sidekick capture already in progress');
      }

      const guard =
        msg.hideAuthoredBy === 'others'
          ? assertFullCategoryCoverage(host.visibilityGuard)
          : undefined;
      const maxDim = resolveSidekickCaptureMaxDim(host.quality, host.preset, msg.maxDim);
      const encoder = host.encodeWebp ?? encodeRgbaToWebp;

      active = true;
      const totalStart = performance.now();
      let restore: (() => void) | undefined;
      try {
        if (guard) {
          restore = guard.hideOthers();
          if (typeof restore !== 'function') {
            throw new Error('sidekick capture fail-closed: visibility guard returned no restorer');
          }
        }

        const readbackStart = performance.now();
        let frame: {
          readonly width: number;
          readonly height: number;
          readonly rgba: Uint8Array<ArrayBuffer>;
        };
        try {
          frame = await host.captureOneShot({ scale: 1, maxDim });
        } finally {
          if (restore) {
            const fn = restore;
            restore = undefined;
            fn();
          }
        }
        const readbackMs = Math.max(0, performance.now() - readbackStart);

        const encodeStart = performance.now();
        const webp = await encoder(frame.rgba, frame.width, frame.height, host.webpQuality);
        if (!isValidWebpBytes(webp)) {
          throw new Error('sidekick capture fail-closed: encoder did not return valid WebP bytes');
        }
        const encodeMs = Math.max(0, performance.now() - encodeStart);
        const totalMs = Math.max(0, performance.now() - totalStart);

        obs.hist('sidekick.capture.ms').add(totalMs);
        obs.count('sidekick.capture.bytes', webp.byteLength);

        const reply: SidekickCaptureReply = {
          v: PROTOCOL_VERSION,
          type: 'sidekickCapture',
          id: msg.id,
          webp,
        };
        return {
          reply,
          transfer: [webp],
          metrics: {
            width: frame.width,
            height: frame.height,
            bytes: webp.byteLength,
            readbackMs,
            encodeMs,
            totalMs,
          },
        };
      } finally {
        if (restore) {
          try {
            restore();
          } catch {
            // Ensure active lock releases even if restore throws.
          }
        }
        active = false;
      }
    },
  };
}
