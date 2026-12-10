# Should 30-second crash replay input traces be uploaded in dev/preview telemetry or kept local-only?

- Status: answered (see `docs/decisions/2026-12-09-crash-replay-dev-preview-only.md`)
- Asked: 2026-12-08 by [antigravity hydrogen-l-tf-xhigh], for task sim-crash-replay (#181)
- Blocks: production/collector upload path in step 3 of sim-crash-replay (the local typed-array ring buffer and `?flags=crash-replay` flag work cleanly with option a while waiting)

## Context
Issue `#181` proposes keeping a 30-second circular buffer (`1,800` ticks at `60 Hz`) of quantized `InputState` deltas plus starting `(RingSpec, RingPos, look, timeS)` so uncaught errors, WebGPU failures, and tab crashes (`obs-unclean-exit`) are deterministically reproducible. However, `docs/design/32-telemetry-privacy.md` currently states `"Never collected: ... input recordings, session replay"`, and `apps/collector/src/routes/obs.ts` caps error/event `d` payloads at `MAX_DATA = 4096` bytes (`OBS_MAX_BATCH_BYTES = 65536`).

## Options
a) Dev and preview opt-in only, behind `?flags=crash-replay` (Recommended). Quantized traces (`<= 3.5 KB`) may attach to dev/preview error records and local `unclean-exit` markers when telemetry is enabled and `?flags=crash-replay` is set, while production strips traces and keeps `32-telemetry-privacy.md` strict.
b) Local-only export everywhere behind `?flags=crash-replay`. Never upload input traces to any collector (`dev`, `preview`, or `prod`); only copy/download the encoded trace locally for bug reports.
c) Dev, preview, and production error reports (consent-gated). Update `docs/design/32-telemetry-privacy.md` and the onboarding notice to permit uploading quantized `<= 3.5 KB` crash-only input rings on opted-in production errors and crashes.

## Recommendation
Option (a) (`Dev and preview opt-in only, behind ?flags=crash-replay`). It preserves our strict production privacy pledge in `32-telemetry-privacy.md` with zero player exposure while still letting QA, preview testers, and automated browser runs capture deterministic 30-second bug reproducers within `collector`'s `MAX_DATA = 4096` cap.
