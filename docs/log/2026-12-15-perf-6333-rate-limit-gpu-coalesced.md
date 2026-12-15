# 2026-12-15 — Rate-limit `render.gpu_coalesced` obs emissions (`Closes #6333`)

- **Branch:** `antigravity/perf-6333-rate-limit-gpu-coalesced` (base: `origin/main` `cfe029180`)
- **Author:** `[antigravity render-post]`
- **Files owned:** `packages/render/src/frame/coalesce-telemetry.ts`, `packages/render/src/frame/coalesce-telemetry.test.ts`, `docs/log/2026-12-15-perf-6333-rate-limit-gpu-coalesced.md`

## Problem

Live production telemetry (`arcward.app/admin/api/summary?since=2h`) recorded `render.gpu_coalesced` emitting 99 out of 154 total `events` rows in a single 2-minute player session whenever camera panning oscillated optional passes (`inscriptions`, `groundcover`) across frustum culling boundaries, plus a 300-frame (~5 s) periodic refresh.

## Progress

- Claimed `#6333`, opened draft PR, implementing trailing-edge cooldown (`MIN_OBS_EMIT_INTERVAL_FRAMES = 600`) and `PERIODIC_REFRESH_FRAMES = 3600` in `packages/render/src/frame/coalesce-telemetry.ts`.
