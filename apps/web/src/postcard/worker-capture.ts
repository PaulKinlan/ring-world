// Render-worker one-shot RGBA8 frame capture client (`captureFrame` / `capturedFrame`, #251).
// Returns frames rendered at the requested scale (`1×` or true `2×` supersampled, capped at
// `maxDim` and the GPU's `maxTextureDimension2D`) without keeping persistent swapchain `COPY_SRC`.
import { type MainToRender, PROTOCOL_VERSION, type RenderToMain } from '@arcward/core';
import type { Channel } from '@arcward/transport';
import type { CapturedFrame, FrameCaptureProvider, FrameCaptureRequestOptions } from './capture.ts';
import { MAX_POSTCARD_DIM_PX } from './compose.ts';

const DEFAULT_WORKER_CAPTURE_TIMEOUT_MS = 8000;

export type RenderCaptureChannel = Pick<Channel<RenderToMain, MainToRender>, 'send' | 'on'>;

export interface RawCapturedFrame {
  readonly width: number;
  readonly height: number;
  readonly rgba: ArrayBuffer;
  readonly scale: 1 | 2;
}

export interface WorkerFrameCaptureHandle {
  requestRaw(req?: FrameCaptureRequestOptions): Promise<RawCapturedFrame>;
  readonly provider: FrameCaptureProvider;
  dispose(): void;
}

interface PendingRequest {
  readonly scale: 1 | 2;
  readonly timer: ReturnType<typeof setTimeout>;
  resolve(frame: RawCapturedFrame): void;
  reject(err: Error): void;
}

/**
 * Creates a cancellable `captureFrame` client bound to the app's render-worker channel.
 * Call `dispose()` on teardown to unsubscribe and reject any in-flight request cleanly.
 */
export function createWorkerFrameCapture(
  render: RenderCaptureChannel,
  timeoutMs: number = DEFAULT_WORKER_CAPTURE_TIMEOUT_MS,
): WorkerFrameCaptureHandle {
  const safeTimeoutMs =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : DEFAULT_WORKER_CAPTURE_TIMEOUT_MS;
  let nextId = 1;
  let disposed = false;
  const pending = new Map<number, PendingRequest>();

  const off = render.on('capturedFrame', (msg) => {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || !Object.hasOwn(msg, 'id')) return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    clearTimeout(entry.timer);
    const rawRgba = Object.hasOwn(msg, 'rgba') ? msg.rgba : null;
    const rawError = Object.hasOwn(msg, 'error') ? msg.error : undefined;
    if (rawRgba === null || rawError || !(rawRgba instanceof ArrayBuffer)) {
      entry.reject(
        new Error(
          typeof rawError === 'string' && rawError.length > 0
            ? rawError
            : 'Render worker returned no frame pixels',
        ),
      );
      return;
    }
    const width = Object.hasOwn(msg, 'width') ? msg.width : undefined;
    const height = Object.hasOwn(msg, 'height') ? msg.height : undefined;
    if (
      !(
        typeof width === 'number' &&
        Number.isSafeInteger(width) &&
        width > 0 &&
        typeof height === 'number' &&
        Number.isSafeInteger(height) &&
        height > 0
      )
    ) {
      entry.reject(new Error(`Invalid captured frame dimensions (${width}×${height})`));
      return;
    }
    const expectedBytes = width * height * 4;
    if (!Number.isSafeInteger(expectedBytes) || rawRgba.byteLength !== expectedBytes) {
      entry.reject(
        new Error(
          `Captured frame byte length mismatch (got ${rawRgba.byteLength}, expected ${expectedBytes})`,
        ),
      );
      return;
    }
    entry.resolve({
      width,
      height,
      rgba: rawRgba,
      scale: entry.scale,
    });
  });

  const requestRaw = (req: FrameCaptureRequestOptions = {}): Promise<RawCapturedFrame> => {
    if (disposed) return Promise.reject(new Error('Worker frame capture disposed'));
    const safeReq = req && typeof req === 'object' && !Array.isArray(req) ? req : {};
    const scale: 1 | 2 = safeReq.scale === 2 ? 2 : 1;
    const rawMaxDim = safeReq.maxDim;
    const maxDim =
      typeof rawMaxDim === 'number' && Number.isFinite(rawMaxDim) && rawMaxDim >= 1
        ? Math.min(MAX_POSTCARD_DIM_PX, Math.floor(rawMaxDim))
        : MAX_POSTCARD_DIM_PX;
    const id = nextId++;
    return new Promise<RawCapturedFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Timed out waiting for render worker frame capture'));
      }, safeTimeoutMs);
      (timer as { unref?: () => void }).unref?.();
      pending.set(id, { scale, timer, resolve, reject });
      try {
        render.send({ v: PROTOCOL_VERSION, type: 'captureFrame', id, scale, maxDim });
      } catch (err) {
        pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  };

  const provider: FrameCaptureProvider = async (
    req?: FrameCaptureRequestOptions,
  ): Promise<CapturedFrame> => {
    const raw = await requestRaw(req);
    const pixels = new Uint8ClampedArray(raw.rgba);
    const imageData = new ImageData(pixels, raw.width, raw.height);
    const bitmap = await createImageBitmap(imageData);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      via: 'provider',
      nativeScale: raw.scale,
      release: () => bitmap.close(),
    };
  };

  return {
    requestRaw,
    provider,
    dispose() {
      if (disposed) return;
      disposed = true;
      try {
        off();
      } catch {
        // Isolate channel unsubscribe errors so pending requests and timers always clear.
      }
      const err = new Error('Worker frame capture disposed');
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(err);
      }
      pending.clear();
    },
  };
}
