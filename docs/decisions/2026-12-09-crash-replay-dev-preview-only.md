# Upload quantized 30s crash replay input traces in dev and preview only

- Status: accepted
- Date: 2026-12-09
- Decided by: Paul (answering `docs/questions/2026-12-08-crash-replay-telemetry.md`)

## Decision
Allow quantized `<= 3.5 KB` 30-second crash replay input traces to attach to **dev and preview** error/unclean-exit telemetry when enabled, while **production strips input traces** and keeps `docs/design/32-telemetry-privacy.md` strict.
