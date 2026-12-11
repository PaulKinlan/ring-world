# Log: #4800 Slice 3 — Progressive WebCodecs Canvas Clip Capture & `AudioContext.setSinkId()` Helper

- **Date:** 2026-12-10
- **Agent:** Antigravity (`gemini-flash-next`, swarm worker `render-sky`)
- **Branch:** `antigravity/feat-4800-webcodecs-sinkid`
- **Issue:** Refs `#4800` (Slice 3; 100% disjoint from Slice 1 Keyboard Lock/haptics & Slice 2 Document PiP)

## Summary of Changes

Added two 100% lazy, zero-dependency, progressive browser capability modules under `apps/web/src/` (`0 B` added to bare `/` entry chunks):

1. **`apps/web/src/clip-capture/` (`types.ts`, `capabilities.ts`, `webm-muxer.ts`, `recorder.ts`, `index.ts`):**
   - `probeClipCaptureSupport`: feature-detects `VideoEncoder` + `VideoFrame` (`isConfigSupported` probing `vp09.00.10.08` VP9, `avc1.42001E` H.264, `vp8` VP8 with timeout and error guards; aligns dimensions to even `>= 2` pixels), falls back to `MediaRecorder` (`video/webm;codecs=vp9` -> `vp8` -> `video/webm` -> `video/mp4`) or `'unsupported'`.
   - `muxWebmVideoTrack`: pure EBML/WebM & Matroska single-video-track muxer emitting `0x1A45DFA3` headers, Segment Info (`1 ms` TimestampScale), Tracks (`V_VP9` / `V_VP8` / `V_MPEG4/ISO/AVC`), and rolling Clusters with `int16`-bounded `SimpleBlock` offsets normalized relative to the first frame timestamp.
   - `createFlightClipCapture`: 60 fps canvas recorder enforcing `maxDurationMs` (capped `<= 60_000 ms`), `maxBytes` (capped `<= 64 MiB`), `encodeQueueSize >= maxEncodeQueueSize` backpressure drops, guaranteed `VideoFrame.close()` in `try/finally`, idempotent `VideoEncoder.close()`, and full `MediaStream` track teardown on `MediaRecorder` finish/abort.
2. **`apps/web/src/audio/output-device.ts`:**
   - Zero-allocation `isAudioOutputSelectionSupported`, permission/error-safe `listAudioOutputDevices`, sanitized `resolveAudioSinkArgument` / `setAudioContextSinkId` (handling `'default'` / `''`, Chrome's silent `{ type: 'none' }` sink, closed contexts, and rejected promises), `readCurrentAudioSinkId`, and `watchAudioOutputChanges` (`devicechange` + `sinkchange` with idempotent `dispose()`).
3. **Tests:**
   - `apps/web/src/clip-capture/clip-capture.test.ts`: cold-boot zero-footprint guard scanning `main.ts`, `app.ts`, `skeleton/*.ts`, and `flags/*.ts`, codec probe ordering, EBML/WebM binary validation across multi-second & non-zero offsets, WebCodecs `frame.close()`/`encoder.close()` guarantee on throw/abort/backpressure/caps, MediaRecorder fallback, and unsupported fallback.
   - `apps/web/src/audio/output-device.test.ts`: capability detection, sanitized device enumeration, sink resolution/switching (`'silent'`, `'default'`, device IDs), closed/invalid/error guards, and listener cleanup.

## Verification

- `biome check src/audio/output-device.ts src/audio/output-device.test.ts src/clip-capture`: `8` files passed (`0` errors/warnings).
- `pnpm --filter @arcward/web typecheck`: passed (`tsconfig.json` + `tsconfig.node.json`).
- `vitest run --project node src/audio/output-device.test.ts src/clip-capture/clip-capture.test.ts --repeats 10`: `2/2` files, `11/11` tests × 10 passed (`423 ms`).
- `vitest run --project node src/skeleton/bundle-diet.test.ts`: `4/4` passed (`4.14 s`).
- Final `pnpm install --frozen-lockfile --prefer-offline && pnpm check --browser=none` run after committing all changes.
