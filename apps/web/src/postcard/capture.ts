// Clean frame readback helper for postcard export (#251). Because the overlay DOM lives outside
// `<canvas id="game">`, grabbing the presented canvas frame captures an unobstructed world view
// without flashing HUD chrome or setting persistent `readable: true` on the WebGPU swapchain.
// An optional `provider` plugs in cleanly for tests and for a future one-shot render-worker
// `captureFrame` message once the core message contract lands.

export interface FrameCaptureRequestOptions {
  readonly scale?: 1 | 2;
  readonly maxDim?: number;
}

export interface CapturedFrame {
  readonly source: CanvasImageSource;
  readonly width: number;
  readonly height: number;
  readonly via: 'provider' | 'stream' | 'bitmap';
  /** Set when `provider` already rendered the frame at the requested output scale (`1` or `2`). */
  readonly nativeScale?: 1 | 2;
  release(): void;
}

export type FrameCaptureProvider = (req?: FrameCaptureRequestOptions) => Promise<CapturedFrame>;

export interface CaptureCanvasOptions {
  /** Overrides default canvas readback (for tests or render-worker one-shot readback). */
  readonly provider?: FrameCaptureProvider;
  /** Requested render scale and pixel cap forwarded to `provider`. */
  readonly request?: FrameCaptureRequestOptions;
  /** Fall back to `captureStream()` / `createImageBitmap()` if `provider` rejects. Default false. */
  readonly fallbackOnProviderError?: boolean;
  /** Maximum milliseconds to wait for a compositor frame from `captureStream()`. Default 2500. */
  readonly timeoutMs?: number;
}

interface CanvasCaptureTrack extends MediaStreamTrack {
  requestFrame?(): void;
}

const DEFAULT_TIMEOUT_MS = 2500;

async function waitForVideoFrame(video: HTMLVideoElement, timeoutMs: number): Promise<void> {
  const hasRvfc = typeof video.requestVideoFrameCallback === 'function';
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let rvfcHandle: number | undefined;
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener('loadeddata', onData);
      video.removeEventListener('error', onError);
      if (rvfcHandle !== undefined && typeof video.cancelVideoFrameCallback === 'function') {
        video.cancelVideoFrameCallback(rvfcHandle);
      }
    };
    const finish = (): boolean => {
      if (settled) return true;
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        settled = true;
        cleanup();
        resolve();
        return true;
      }
      return false;
    };
    const scheduleRvfc = () => {
      if (!hasRvfc || settled || rvfcHandle !== undefined) return;
      rvfcHandle = video.requestVideoFrameCallback(() => {
        rvfcHandle = undefined;
        if (!finish()) scheduleRvfc();
      });
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const onData = () => {
      if (hasRvfc) scheduleRvfc();
      else finish();
    };
    const onError = () => fail(new Error('Canvas capture video stream errored'));
    const timer = setTimeout(() => {
      if (!finish()) fail(new Error('Timed out waiting for a rendered frame'));
    }, timeoutMs);

    video.addEventListener('loadeddata', onData, { once: true });
    video.addEventListener('error', onError, { once: true });
    scheduleRvfc();
    void video.play().catch((err: unknown) => {
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) finish();
      else fail(err instanceof Error ? err : new Error(String(err)));
    });
  });
}

async function captureViaStream(
  canvas: HTMLCanvasElement,
  timeoutMs: number,
): Promise<CapturedFrame> {
  if (typeof canvas.captureStream !== 'function') {
    throw new Error('captureStream is unavailable on this browser');
  }
  const stream = canvas.captureStream(30);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.srcObject = stream;
  try {
    const track = stream.getVideoTracks()[0] as CanvasCaptureTrack | undefined;
    track?.requestFrame?.();
    await waitForVideoFrame(video, timeoutMs);
    const bitmap = await createImageBitmap(video);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      via: 'stream',
      release: () => bitmap.close(),
    };
  } finally {
    for (const track of stream.getTracks()) track.stop();
    video.pause();
    video.srcObject = null;
  }
}

async function captureViaBitmap(canvas: HTMLCanvasElement): Promise<CapturedFrame> {
  const bitmap = await createImageBitmap(canvas);
  return {
    source: bitmap,
    width: bitmap.width,
    height: bitmap.height,
    via: 'bitmap',
    release: () => bitmap.close(),
  };
}

/** Captures a single clean HUD-free frame from `canvas` (or from `options.provider`). */
export async function captureCanvasFrame(
  canvas: HTMLCanvasElement,
  options: CaptureCanvasOptions = {},
): Promise<CapturedFrame> {
  if (options.provider) {
    try {
      return await options.provider(options.request);
    } catch (providerErr) {
      if (!options.fallbackOnProviderError) throw providerErr;
    }
  }
  if (!(canvas.width > 0 && canvas.height > 0)) {
    throw new Error('Game canvas has no rendered pixels yet');
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  try {
    return await captureViaStream(canvas, timeoutMs);
  } catch (streamErr) {
    try {
      return await captureViaBitmap(canvas);
    } catch {
      throw streamErr instanceof Error ? streamErr : new Error(String(streamErr));
    }
  }
}
