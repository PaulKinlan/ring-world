# 2026-12-13 — Perf: `CavesLightingPass` coalesced 1440p path (#5956)

**Owner:** `[antigravity opus-5.5-high]`
**Issue:** #5956

## Scope

`packages/render/src/caves-lighting/**` and this log.

## Status

Started. Profiling where the 0.75 ms of `wall_mixed_1440p` on the coalesced (full-res, shared color pass) path goes.
