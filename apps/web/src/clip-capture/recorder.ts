// Lazy 60 fps WebCodecs (`VideoEncoder` + `VideoFrame`) flight clip capture with MediaRecorder
// fallback, bounded duration/size, queue backpressure, and guaranteed frame/encoder cleanup
// (Refs #4800 Slice 3).
import { obs } from '@arcward/obs';
import {
  alignEvenClipDimensions,
  hasWebCodecsVideoSupport,
  probeClipCaptureSupport,
} from './capabilities.ts';
import type {
  ClipCaptureBackend,
  ClipCaptureOptions,
  ClipCaptureResult,
  ClipCaptureRuntimeGlobals,
  ClipCaptureSession,
  ClipCodecCandidate,
  ClipEncodedVideoChunkLike,
  ClipMediaRecorderLike,
  ClipMediaStreamLike,
  ClipVideoEncoderLike,
  ClipVideoFrameLike,
} from './types.ts';
import { type MuxedVideoFrame, muxWebmVideoTrack } from './webm-muxer.ts';

export const DEFAULT_CLIP_FPS = 60;
export const DEFAULT_CLIP_BITRATE_BPS = 8_000_000;
export const DEFAULT_CLIP_MAX_DURATION_MS = 15_000;
export const MAX_CLIP_DURATION_MS = 60_000;
export const DEFAULT_CLIP_MAX_BYTES = 32 * 1024 * 1024;
export const MAX_CLIP_BYTES = 64 * 1024 * 1024;
export const DEFAULT_MAX_ENCODE_QUEUE = 4;

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(raw)));
}

function stopMediaStream(stream: ClipMediaStreamLike | null | undefined): void {
  try {
    const tracks = stream?.getTracks?.();
    if (!Array.isArray(tracks)) return;
    for (let i = 0; i < tracks.length; i++) {
      try {
        tracks[i]?.stop?.();
      } catch {
        // Best-effort track cleanup.
      }
    }
  } catch {
    // Ignore mock stream errors.
  }
}

function createUnsupportedSession(
  width: number,
  height: number,
  fps: number,
  maxDurationMs: number,
  maxBytes: number,
  backend: ClipCaptureBackend = 'unsupported',
): ClipCaptureSession {
  return {
    backend,
    width,
    height,
    fps,
    maxDurationMs,
    maxBytes,
    captureFrame() {
      return false;
    },
    async finish(): Promise<ClipCaptureResult> {
      return {
        ok: false,
        backend,
        reason: 'unsupported',
        message: 'Neither WebCodecs VideoEncoder nor MediaRecorder canvas capture is supported.',
        framesCaptured: 0,
        framesDropped: 0,
      };
    },
    abort() {},
  };
}

function createWebCodecsSession(
  opts: ClipCaptureOptions,
  codec: ClipCodecCandidate,
  width: number,
  height: number,
  fps: number,
  bitrateBps: number,
  maxDurationMs: number,
  maxBytes: number,
  globals: ClipCaptureRuntimeGlobals,
): ClipCaptureSession {
  const VideoEncoderCtor = globals.VideoEncoder;
  const VideoFrameCtor = globals.VideoFrame;
  if (!VideoEncoderCtor || !VideoFrameCtor) {
    return createUnsupportedSession(width, height, fps, maxDurationMs, maxBytes);
  }

  const maxQueue = clampInt(opts.maxEncodeQueueSize, DEFAULT_MAX_ENCODE_QUEUE, 1, 32);
  const keyInterval = clampInt(opts.keyFrameIntervalFrames, fps, 1, 600);
  const frameStepUs = Math.round(1_000_000 / fps);

  const chunks: MuxedVideoFrame[] = [];
  let codecPrivate: Uint8Array | undefined;
  let encodedBytes = 0;
  let framesCaptured = 0;
  let framesDropped = 0;
  let firstTimestampUs: number | null = null;
  let lastTimestampUs = 0;
  let aborted = false;
  let sizeExceeded = false;
  let durationReached = false;
  let closed = false;
  let errorMessage: string | null = null;
  let finishPromise: Promise<ClipCaptureResult> | null = null;
  let encoder: ClipVideoEncoderLike | null = null;

  const closeEncoderSafely = () => {
    const target = encoder;
    encoder = null;
    if (!target) return;
    try {
      if (target.state !== 'closed') {
        target.close();
      }
    } catch {
      // Idempotent encoder close guard.
    }
  };

  try {
    encoder = new VideoEncoderCtor({
      output(chunk: ClipEncodedVideoChunkLike, metadata) {
        if (aborted || sizeExceeded) return;
        const desc = metadata?.decoderConfig?.description;
        if (desc && !codecPrivate) {
          if (desc instanceof ArrayBuffer) {
            codecPrivate = new Uint8Array(desc.slice(0));
          } else if (ArrayBuffer.isView(desc)) {
            codecPrivate = new Uint8Array(
              desc.buffer.slice(desc.byteOffset, desc.byteOffset + desc.byteLength),
            );
          }
        }
        const len = Math.max(0, Math.floor(chunk.byteLength));
        if (encodedBytes + len > maxBytes) {
          sizeExceeded = true;
          chunks.length = 0;
          return;
        }
        const buf = new Uint8Array(len);
        chunk.copyTo(buf);
        chunks.push({
          data: buf,
          timestampUs: chunk.timestamp,
          isKeyFrame: chunk.type === 'key',
        });
        encodedBytes += len;
      },
      error(err: unknown) {
        errorMessage = err instanceof Error ? err.message : String(err || 'VideoEncoder error');
        obs.error(err, { source: 'clip-capture.encoder' });
        closeEncoderSafely();
      },
    });

    const config =
      codec.id === 'h264'
        ? {
            codec: codec.codec,
            width,
            height,
            bitrate: bitrateBps,
            framerate: fps,
            latencyMode: 'realtime' as const,
            avc: { format: 'annexb' as const },
          }
        : {
            codec: codec.codec,
            width,
            height,
            bitrate: bitrateBps,
            framerate: fps,
            latencyMode: 'realtime' as const,
          };
    encoder.configure(config);
  } catch (err) {
    errorMessage =
      err instanceof Error ? err.message : String(err || 'Failed to configure encoder');
    closeEncoderSafely();
  }

  return {
    backend: 'webcodecs',
    width,
    height,
    fps,
    maxDurationMs,
    maxBytes,
    captureFrame(timestampUs?: number): boolean {
      if (
        closed ||
        aborted ||
        sizeExceeded ||
        durationReached ||
        errorMessage !== null ||
        !encoder ||
        encoder.state === 'closed'
      ) {
        return false;
      }
      const tsUs =
        typeof timestampUs === 'number' && Number.isFinite(timestampUs) && timestampUs >= 0
          ? Math.round(timestampUs)
          : framesCaptured * frameStepUs;
      if (firstTimestampUs === null) {
        firstTimestampUs = tsUs;
      }
      if ((tsUs - firstTimestampUs) / 1000 >= maxDurationMs) {
        durationReached = true;
        return false;
      }
      const queueSize = encoder.encodeQueueSize ?? 0;
      if (queueSize >= maxQueue) {
        framesDropped++;
        return false;
      }

      let frame: ClipVideoFrameLike | null = null;
      try {
        frame = new VideoFrameCtor(opts.canvas, {
          timestamp: tsUs,
          duration: frameStepUs,
          alpha: 'discard',
        });
        const keyFrame = framesCaptured === 0 || framesCaptured % keyInterval === 0;
        encoder.encode(frame, { keyFrame });
        framesCaptured++;
        lastTimestampUs = Math.max(lastTimestampUs, tsUs);
        return true;
      } catch (err) {
        errorMessage =
          err instanceof Error ? err.message : String(err || 'VideoFrame encode failed');
        obs.error(err, { source: 'clip-capture.encodeFrame' });
        closeEncoderSafely();
        return false;
      } finally {
        try {
          frame?.close();
        } catch {
          // Always release VideoFrame GPU handle safely.
        }
      }
    },
    finish(): Promise<ClipCaptureResult> {
      if (finishPromise) return finishPromise;
      finishPromise = (async () => {
        closed = true;
        const target = encoder;
        try {
          if (!aborted && !errorMessage && !sizeExceeded && target && target.state !== 'closed') {
            await target.flush();
          }
        } catch (err) {
          if (!errorMessage) {
            errorMessage = err instanceof Error ? err.message : String(err || 'flush failed');
          }
        } finally {
          closeEncoderSafely();
        }

        if (aborted) {
          chunks.length = 0;
          return {
            ok: false,
            backend: 'webcodecs',
            reason: 'aborted',
            message: 'Clip capture was aborted.',
            framesCaptured,
            framesDropped,
          };
        }
        if (sizeExceeded) {
          chunks.length = 0;
          return {
            ok: false,
            backend: 'webcodecs',
            reason: 'size-exceeded',
            message: `Clip capture exceeded maxBytes (${maxBytes} B).`,
            framesCaptured,
            framesDropped,
          };
        }
        if (errorMessage !== null) {
          chunks.length = 0;
          return {
            ok: false,
            backend: 'webcodecs',
            reason: 'error',
            message: errorMessage,
            framesCaptured,
            framesDropped,
          };
        }
        const durationMs =
          firstTimestampUs === null
            ? 0
            : Math.max(0, Math.round((lastTimestampUs - firstTimestampUs + frameStepUs) / 1000));
        const muxed = muxWebmVideoTrack(chunks, {
          width,
          height,
          codecId: codec.muxerCodecId,
          container: codec.container,
          durationMs,
          ...(codecPrivate ? { codecPrivate } : {}),
        });
        chunks.length = 0;
        if (muxed.byteLength > maxBytes) {
          return {
            ok: false,
            backend: 'webcodecs',
            reason: 'size-exceeded',
            message: `Muxed clip container (${muxed.byteLength} B) exceeded maxBytes (${maxBytes} B).`,
            framesCaptured,
            framesDropped,
          };
        }
        const bytesCopy = new Uint8Array(muxed.byteLength);
        bytesCopy.set(muxed);
        const blob = new Blob([bytesCopy], { type: codec.mimeType });
        obs.event('clip_capture.complete', {
          backend: 'webcodecs',
          codec: codec.id,
          framesCaptured,
          bytes: blob.size,
        });
        return {
          ok: true,
          backend: 'webcodecs',
          codec: codec.codec,
          mimeType: codec.mimeType,
          width,
          height,
          framesCaptured,
          framesDropped,
          durationMs,
          blob,
        };
      })();
      return finishPromise;
    },
    abort() {
      if (aborted) return;
      aborted = true;
      closed = true;
      chunks.length = 0;
      closeEncoderSafely();
    },
  };
}

function createMediaRecorderSession(
  opts: ClipCaptureOptions,
  mimeType: string | null,
  width: number,
  height: number,
  fps: number,
  bitrateBps: number,
  maxDurationMs: number,
  maxBytes: number,
  globals: ClipCaptureRuntimeGlobals,
): ClipCaptureSession {
  const MediaRecorderCtor = globals.MediaRecorder;
  if (!MediaRecorderCtor || typeof opts.canvas.captureStream !== 'function') {
    return createUnsupportedSession(width, height, fps, maxDurationMs, maxBytes);
  }

  let stream: ClipMediaStreamLike | null = null;
  let recorder: ClipMediaRecorderLike | null = null;
  const parts: Blob[] = [];
  let collectedBytes = 0;
  let framesCaptured = 0;
  let aborted = false;
  let sizeExceeded = false;
  let closed = false;
  let errorMessage: string | null = null;
  let stopResolve: (() => void) | null = null;
  let finishPromise: Promise<ClipCaptureResult> | null = null;
  const startedAtMs = Date.now();

  const stopTracks = () => {
    stopMediaStream(stream);
    stream = null;
  };

  try {
    stream = opts.canvas.captureStream(fps);
    recorder = new MediaRecorderCtor(stream, {
      ...(mimeType ? { mimeType } : {}),
      videoBitsPerSecond: bitrateBps,
    });
    recorder.ondataavailable = (ev) => {
      const data = ev?.data;
      if (!data || data.size <= 0 || aborted || sizeExceeded) return;
      if (collectedBytes + data.size > maxBytes) {
        sizeExceeded = true;
        parts.length = 0;
        try {
          if (recorder?.state && recorder.state !== 'inactive') recorder.stop();
        } catch {
          // Ignore stop errors during overflow abort.
        }
        return;
      }
      collectedBytes += data.size;
      parts.push(data);
    };
    recorder.onstop = () => {
      stopTracks();
      stopResolve?.();
      stopResolve = null;
    };
    recorder.onerror = (ev) => {
      const err = ev?.error;
      errorMessage = err instanceof Error ? err.message : String(err || 'MediaRecorder error');
      stopTracks();
      stopResolve?.();
      stopResolve = null;
    };
    recorder.start(250);
  } catch (err) {
    errorMessage = err instanceof Error ? err.message : String(err || 'MediaRecorder init failed');
    stopTracks();
    recorder = null;
  }

  return {
    backend: 'mediarecorder',
    width,
    height,
    fps,
    maxDurationMs,
    maxBytes,
    captureFrame(): boolean {
      if (closed || aborted || sizeExceeded || errorMessage !== null || !recorder) {
        return false;
      }
      if (Date.now() - startedAtMs >= maxDurationMs) {
        return false;
      }
      framesCaptured++;
      return true;
    },
    finish(): Promise<ClipCaptureResult> {
      if (finishPromise) return finishPromise;
      finishPromise = (async () => {
        closed = true;
        if (recorder && recorder.state !== 'inactive' && !errorMessage) {
          await new Promise<void>((resolve) => {
            stopResolve = resolve;
            try {
              recorder?.stop();
            } catch (err) {
              errorMessage = err instanceof Error ? err.message : String(err || 'stop failed');
              stopResolve = null;
              resolve();
            }
          });
        }
        stopTracks();

        if (aborted) {
          parts.length = 0;
          return {
            ok: false,
            backend: 'mediarecorder',
            reason: 'aborted',
            message: 'Clip capture was aborted.',
            framesCaptured,
            framesDropped: 0,
          };
        }
        if (sizeExceeded) {
          parts.length = 0;
          return {
            ok: false,
            backend: 'mediarecorder',
            reason: 'size-exceeded',
            message: `Clip capture exceeded maxBytes (${maxBytes} B).`,
            framesCaptured,
            framesDropped: 0,
          };
        }
        if (errorMessage !== null) {
          parts.length = 0;
          return {
            ok: false,
            backend: 'mediarecorder',
            reason: 'error',
            message: errorMessage,
            framesCaptured,
            framesDropped: 0,
          };
        }
        const effectiveMime = mimeType ?? 'video/webm';
        const blob = new Blob(parts, { type: effectiveMime });
        parts.length = 0;
        const durationMs = Math.min(maxDurationMs, Math.max(0, Date.now() - startedAtMs));
        return {
          ok: true,
          backend: 'mediarecorder',
          codec: effectiveMime,
          mimeType: effectiveMime,
          width,
          height,
          framesCaptured,
          framesDropped: 0,
          durationMs,
          blob,
        };
      })();
      return finishPromise;
    },
    abort() {
      if (aborted) return;
      aborted = true;
      closed = true;
      parts.length = 0;
      try {
        if (recorder && recorder.state !== 'inactive') {
          recorder.stop();
        }
      } catch {
        // Ignore abort stop errors.
      }
      stopTracks();
      stopResolve?.();
      stopResolve = null;
    },
  };
}

/**
 * Starts a bounded flight clip capture session on the target canvas, selecting WebCodecs
 * (`VideoEncoder` + `VideoFrame` + minimal WebM muxer) first, `MediaRecorder` fallback second,
 * or a non-throwing `'unsupported'` session when neither API is available.
 */
export async function createFlightClipCapture(
  opts: ClipCaptureOptions,
): Promise<ClipCaptureSession> {
  const globals = opts.globals ?? (globalThis as unknown as ClipCaptureRuntimeGlobals);
  const { width, height } = alignEvenClipDimensions(opts.canvas.width, opts.canvas.height);
  const fps = clampInt(opts.fps, DEFAULT_CLIP_FPS, 1, 60);
  const bitrateBps = clampInt(opts.bitrateBps, DEFAULT_CLIP_BITRATE_BPS, 250_000, 40_000_000);
  const maxDurationMs = clampInt(
    opts.maxDurationMs,
    DEFAULT_CLIP_MAX_DURATION_MS,
    50,
    MAX_CLIP_DURATION_MS,
  );
  const maxBytes = clampInt(opts.maxBytes, DEFAULT_CLIP_MAX_BYTES, 128, MAX_CLIP_BYTES);

  const support = await probeClipCaptureSupport({
    width,
    height,
    fps,
    bitrateBps,
    globals,
  });

  if (
    support.backend === 'webcodecs' &&
    support.selectedCodec &&
    hasWebCodecsVideoSupport(globals)
  ) {
    return createWebCodecsSession(
      opts,
      support.selectedCodec,
      width,
      height,
      fps,
      bitrateBps,
      maxDurationMs,
      maxBytes,
      globals,
    );
  }

  if (support.backend === 'mediarecorder' && typeof opts.canvas.captureStream === 'function') {
    return createMediaRecorderSession(
      opts,
      support.mediaRecorderMimeType,
      width,
      height,
      fps,
      bitrateBps,
      maxDurationMs,
      maxBytes,
      globals,
    );
  }

  return createUnsupportedSession(width, height, fps, maxDurationMs, maxBytes, 'unsupported');
}
