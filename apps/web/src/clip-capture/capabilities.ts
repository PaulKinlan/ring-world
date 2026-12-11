// Feature detection & WebCodecs/MediaRecorder codec probing for lazy flight clip capture (Refs #4800 Slice 3).
import type {
  ClipCaptureRuntimeGlobals,
  ClipCodecCandidate,
  ClipMediaRecorderConstructor,
  ClipSupportReport,
  ClipVideoEncoderConstructor,
} from './types.ts';

export const CLIP_PROBE_TIMEOUT_MS = 1_500;

/** Ordered codec candidates probed via `VideoEncoder.isConfigSupported` (`VP9`, `H.264`, `VP8`). */
export const CLIP_CODEC_CANDIDATES: readonly ClipCodecCandidate[] = [
  {
    id: 'vp9',
    codec: 'vp09.00.10.08',
    muxerCodecId: 'V_VP9',
    container: 'webm',
    mimeType: 'video/webm;codecs=vp9',
    label: 'VP9 (WebM)',
  },
  {
    id: 'h264',
    codec: 'avc1.42001E',
    muxerCodecId: 'V_MPEG4/ISO/AVC',
    container: 'matroska',
    mimeType: 'video/x-matroska;codecs=avc1',
    label: 'H.264 (Matroska)',
  },
  {
    id: 'vp8',
    codec: 'vp8',
    muxerCodecId: 'V_VP8',
    container: 'webm',
    mimeType: 'video/webm;codecs=vp8',
    label: 'VP8 (WebM)',
  },
] as const;

export const MEDIARECORDER_MIME_CANDIDATES: readonly string[] = [
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
  'video/mp4',
] as const;

/** Aligns canvas dimensions to even integers `>= 2` required by 4:2:0 video encoders. */
export function alignEvenClipDimensions(
  width: number,
  height: number,
): { readonly width: number; readonly height: number } {
  const safeW = Number.isFinite(width) ? Math.max(2, Math.floor(width)) : 2;
  const safeH = Number.isFinite(height) ? Math.max(2, Math.floor(height)) : 2;
  return {
    width: Math.max(2, safeW & ~1),
    height: Math.max(2, safeH & ~1),
  };
}

/** Returns `true` when both `VideoEncoder` (with `isConfigSupported`) and `VideoFrame` exist. */
export function hasWebCodecsVideoSupport(
  globals: ClipCaptureRuntimeGlobals = globalThis as unknown as ClipCaptureRuntimeGlobals,
): boolean {
  return (
    typeof globals.VideoEncoder === 'function' &&
    typeof globals.VideoEncoder.isConfigSupported === 'function' &&
    typeof globals.VideoFrame === 'function'
  );
}

/** Returns `true` when `MediaRecorder` exists in the current runtime. */
export function hasMediaRecorderSupport(
  globals: ClipCaptureRuntimeGlobals = globalThis as unknown as ClipCaptureRuntimeGlobals,
): boolean {
  return typeof globals.MediaRecorder === 'function';
}

/** Selects the best `MediaRecorder` MIME type, or `null` when unsupported. */
export function selectMediaRecorderMimeType(
  MediaRecorderCtor: ClipMediaRecorderConstructor | undefined,
): string | null {
  if (typeof MediaRecorderCtor !== 'function') return null;
  if (typeof MediaRecorderCtor.isTypeSupported !== 'function') {
    return 'video/webm';
  }
  for (const mime of MEDIARECORDER_MIME_CANDIDATES) {
    try {
      if (MediaRecorderCtor.isTypeSupported(mime)) return mime;
    } catch {
      // Keep probing remaining MIME candidates.
    }
  }
  return null;
}

async function probeCodecSupport(
  Encoder: ClipVideoEncoderConstructor,
  candidate: ClipCodecCandidate,
  width: number,
  height: number,
  framerate: number,
  bitrate: number,
): Promise<boolean> {
  if (typeof Encoder.isConfigSupported !== 'function') return false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const config =
      candidate.id === 'h264'
        ? {
            codec: candidate.codec,
            width,
            height,
            framerate,
            bitrate,
            latencyMode: 'realtime' as const,
            avc: { format: 'annexb' as const },
          }
        : {
            codec: candidate.codec,
            width,
            height,
            framerate,
            bitrate,
            latencyMode: 'realtime' as const,
          };
    const res = await Promise.race([
      Encoder.isConfigSupported(config),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), CLIP_PROBE_TIMEOUT_MS);
        (timer as { unref?: () => void } | null)?.unref?.();
      }),
    ]);
    return Boolean(res?.supported);
  } catch {
    return false;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/**
 * Probes `VideoEncoder` codec configs (`VP9` -> `H.264` -> `VP8`) and `MediaRecorder` availability,
 * returning the active capture backend or `'unsupported'` without throwing.
 */
export async function probeClipCaptureSupport(
  opts: {
    readonly width?: number;
    readonly height?: number;
    readonly fps?: number;
    readonly bitrateBps?: number;
    readonly globals?: ClipCaptureRuntimeGlobals;
  } = {},
): Promise<ClipSupportReport> {
  const globals = opts.globals ?? (globalThis as unknown as ClipCaptureRuntimeGlobals);
  const { width, height } = alignEvenClipDimensions(opts.width ?? 1280, opts.height ?? 720);
  const fps =
    typeof opts.fps === 'number' && Number.isFinite(opts.fps)
      ? Math.max(1, Math.min(60, Math.round(opts.fps)))
      : 60;
  const bitrate =
    typeof opts.bitrateBps === 'number' && Number.isFinite(opts.bitrateBps)
      ? Math.max(250_000, Math.min(40_000_000, Math.round(opts.bitrateBps)))
      : 8_000_000;

  const webcodecsSupported = hasWebCodecsVideoSupport(globals);
  const supportedCodecs: ClipCodecCandidate[] = [];
  if (webcodecsSupported && globals.VideoEncoder) {
    for (const candidate of CLIP_CODEC_CANDIDATES) {
      if (await probeCodecSupport(globals.VideoEncoder, candidate, width, height, fps, bitrate)) {
        supportedCodecs.push(candidate);
      }
    }
  }

  const mediaRecorderSupported = hasMediaRecorderSupport(globals);
  const mediaRecorderMimeType = selectMediaRecorderMimeType(globals.MediaRecorder);
  // Prefer WebM-compatible codecs (VP9/VP8) when available, else H.264 Matroska, else MediaRecorder.
  const webmFirst =
    supportedCodecs.find((c) => c.container === 'webm') ?? supportedCodecs[0] ?? null;

  if (webmFirst) {
    return {
      backend: 'webcodecs',
      webcodecsSupported: true,
      mediaRecorderSupported,
      selectedCodec: webmFirst,
      supportedCodecs,
      mediaRecorderMimeType,
    };
  }
  if (mediaRecorderSupported) {
    return {
      backend: 'mediarecorder',
      webcodecsSupported,
      mediaRecorderSupported: true,
      selectedCodec: null,
      supportedCodecs: [],
      mediaRecorderMimeType,
    };
  }
  return {
    backend: 'unsupported',
    webcodecsSupported,
    mediaRecorderSupported: false,
    selectedCodec: null,
    supportedCodecs: [],
    mediaRecorderMimeType: null,
  };
}
