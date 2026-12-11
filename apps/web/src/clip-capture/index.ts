// Barrel exports for lazy 60 fps WebCodecs canvas flight clip capture (`Refs #4800` Slice 3).
export {
  alignEvenClipDimensions,
  CLIP_CODEC_CANDIDATES,
  CLIP_PROBE_TIMEOUT_MS,
  hasMediaRecorderSupport,
  hasWebCodecsVideoSupport,
  MEDIARECORDER_MIME_CANDIDATES,
  probeClipCaptureSupport,
  selectMediaRecorderMimeType,
} from './capabilities.ts';
export {
  createFlightClipCapture,
  DEFAULT_CLIP_BITRATE_BPS,
  DEFAULT_CLIP_FPS,
  DEFAULT_CLIP_MAX_BYTES,
  DEFAULT_CLIP_MAX_DURATION_MS,
  DEFAULT_MAX_ENCODE_QUEUE,
  MAX_CLIP_BYTES,
  MAX_CLIP_DURATION_MS,
} from './recorder.ts';
export type {
  ClipCaptureBackend,
  ClipCaptureCanvasLike,
  ClipCaptureOptions,
  ClipCaptureResult,
  ClipCaptureRuntimeGlobals,
  ClipCaptureSession,
  ClipCodecCandidate,
  ClipCodecId,
  ClipEncodedVideoChunkLike,
  ClipMediaRecorderConstructor,
  ClipMediaRecorderLike,
  ClipMediaStreamLike,
  ClipMediaStreamTrackLike,
  ClipSupportReport,
  ClipVideoEncoderConfig,
  ClipVideoEncoderConstructor,
  ClipVideoEncoderLike,
  ClipVideoEncoderSupportResult,
  ClipVideoFrameConstructor,
  ClipVideoFrameLike,
} from './types.ts';
export {
  encodeEbmlVintSize,
  type MuxedVideoFrame,
  muxWebmVideoTrack,
  type WebmMuxOptions,
} from './webm-muxer.ts';
