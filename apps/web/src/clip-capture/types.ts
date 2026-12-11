// Progressive WebCodecs (`VideoEncoder` + `VideoFrame`) flight clip capture & MediaRecorder
// fallback types (Refs #4800 Slice 3).

export type ClipCodecId = 'vp9' | 'h264' | 'vp8';
export type ClipCaptureBackend = 'webcodecs' | 'mediarecorder' | 'unsupported';

export interface ClipCodecCandidate {
  readonly id: ClipCodecId;
  readonly codec: string;
  readonly muxerCodecId: 'V_VP9' | 'V_MPEG4/ISO/AVC' | 'V_VP8';
  readonly container: 'webm' | 'matroska';
  readonly mimeType: string;
  readonly label: string;
}

export interface ClipSupportReport {
  readonly backend: ClipCaptureBackend;
  readonly webcodecsSupported: boolean;
  readonly mediaRecorderSupported: boolean;
  readonly selectedCodec: ClipCodecCandidate | null;
  readonly supportedCodecs: readonly ClipCodecCandidate[];
  readonly mediaRecorderMimeType: string | null;
}

export interface ClipVideoEncoderConfig {
  readonly codec: string;
  readonly width: number;
  readonly height: number;
  readonly bitrate?: number;
  readonly framerate?: number;
  readonly latencyMode?: 'quality' | 'realtime';
  readonly avc?: { readonly format: 'annexb' | 'avc' };
}

export interface ClipEncodedVideoChunkLike {
  readonly type: 'key' | 'delta';
  readonly timestamp: number;
  readonly duration?: number | null;
  readonly byteLength: number;
  copyTo(destination: Uint8Array | ArrayBuffer): void;
}

export interface ClipVideoEncoderSupportResult {
  readonly supported?: boolean;
  readonly config?: ClipVideoEncoderConfig;
}

export interface ClipVideoFrameLike {
  readonly codedWidth?: number;
  readonly codedHeight?: number;
  close(): void;
}

export interface ClipVideoFrameConstructor {
  new (
    source: unknown,
    init?: {
      readonly timestamp: number;
      readonly duration?: number;
      readonly alpha?: 'keep' | 'discard';
    },
  ): ClipVideoFrameLike;
}

export interface ClipVideoEncoderLike {
  readonly state?: string;
  readonly encodeQueueSize?: number;
  configure(config: ClipVideoEncoderConfig): void;
  encode(frame: ClipVideoFrameLike, options?: { readonly keyFrame?: boolean }): void;
  flush(): Promise<void>;
  close(): void;
}

export interface ClipVideoEncoderConstructor {
  isConfigSupported?(config: ClipVideoEncoderConfig): Promise<ClipVideoEncoderSupportResult>;
  new (init: {
    readonly output: (
      chunk: ClipEncodedVideoChunkLike,
      metadata?: { readonly decoderConfig?: { readonly description?: AllowSharedBufferSource } },
    ) => void;
    readonly error: (err: unknown) => void;
  }): ClipVideoEncoderLike;
}

export interface ClipCaptureCanvasLike {
  readonly width: number;
  readonly height: number;
  captureStream?(frameRate?: number): ClipMediaStreamLike;
}

export interface ClipMediaStreamTrackLike {
  stop?(): void;
}

export interface ClipMediaStreamLike {
  getTracks?(): readonly ClipMediaStreamTrackLike[];
}

export interface ClipMediaRecorderLike {
  readonly state?: string;
  ondataavailable: ((event: { readonly data?: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((event: { readonly error?: unknown }) => void) | null;
  start(timesliceMs?: number): void;
  stop(): void;
}

export interface ClipMediaRecorderConstructor {
  isTypeSupported?(mimeType: string): boolean;
  new (
    stream: ClipMediaStreamLike,
    options?: { readonly mimeType?: string; readonly videoBitsPerSecond?: number },
  ): ClipMediaRecorderLike;
}

export interface ClipCaptureRuntimeGlobals {
  readonly VideoEncoder?: ClipVideoEncoderConstructor;
  readonly VideoFrame?: ClipVideoFrameConstructor;
  readonly MediaRecorder?: ClipMediaRecorderConstructor;
}

export interface ClipCaptureOptions {
  /** Source HTMLCanvasElement or OffscreenCanvas to record. */
  readonly canvas: ClipCaptureCanvasLike;
  /** Target frames per second (clamped cleanly to `[1, 60]`, default `60`). */
  readonly fps?: number;
  /** Target bitrate in bps (clamped cleanly to `[250_000, 40_000_000]`, default `8_000_000`). */
  readonly bitrateBps?: number;
  /** Maximum clip duration in milliseconds (clamped cleanly to `[250, 60_000]`, default `15_000`). */
  readonly maxDurationMs?: number;
  /** Maximum encoded payload budget in bytes (clamped cleanly to `[16_384, 67_108_864]`, default `33_554_432`). */
  readonly maxBytes?: number;
  /** Maximum pending frames in `VideoEncoder.encodeQueueSize` before dropping (default `4`). */
  readonly maxEncodeQueueSize?: number;
  /** Keyframe cadence in frames (default `fps`, i.e., every 1.0 s). */
  readonly keyFrameIntervalFrames?: number;
  /** Optional custom runtime globals for deterministic unit tests. */
  readonly globals?: ClipCaptureRuntimeGlobals;
}

export type ClipCaptureResult =
  | {
      readonly ok: true;
      readonly backend: 'webcodecs' | 'mediarecorder';
      readonly codec: string;
      readonly mimeType: string;
      readonly width: number;
      readonly height: number;
      readonly framesCaptured: number;
      readonly framesDropped: number;
      readonly durationMs: number;
      readonly blob: Blob;
    }
  | {
      readonly ok: false;
      readonly backend: ClipCaptureBackend;
      readonly reason: 'unsupported' | 'aborted' | 'size-exceeded' | 'error';
      readonly message: string;
      readonly framesCaptured: number;
      readonly framesDropped: number;
    };

export interface ClipCaptureSession {
  readonly backend: ClipCaptureBackend;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly maxDurationMs: number;
  readonly maxBytes: number;
  /** Captures one canvas frame synchronously (`timestampUs` defaults to frame index * step). Returns false if skipped/stopped. */
  captureFrame(timestampUs?: number): boolean;
  /** Flushes encoded chunks and resolves with the finalized clip Blob (or error outcome). */
  finish(): Promise<ClipCaptureResult>;
  /** Immediately aborts capture, discards chunks, and closes frames/encoder/tracks safely. */
  abort(): void;
}
