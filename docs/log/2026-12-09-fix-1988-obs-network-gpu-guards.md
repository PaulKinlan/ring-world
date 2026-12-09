# 2026-12-09 — Fix `#1988`: Harden `packages/obs` (`sinks/network.ts` & `gpu.ts`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `@waterfalls`)
- **Issue:** `#1988`
- **Branch:** `antigravity/fix-1988-obs-network-gpu-guards`

## What changed

1. **`packages/obs/src/sinks/network.ts`**
   - Eliminated permanent `inFlight` deadlock in `pump()` by clearing `inFlight = undefined` on both fulfillment and rejection (`post(body).then(finish, finish)`), validating `req?.then`, `res?.ok`, `res?.headers?.get?.('retry-after')`, `Number.isFinite(after) && after > 0`, and wrapping `now()` in `safeNow()`.
   - Tracked `backoffSetAt` so a non-monotonic backward clock jump (`t < backoffSetAt`) clears stale 429/503 backoff instead of stalling sends past `MAX_BACKOFF_MS`.
   - Early-returned on empty `records` in `write()` (preventing unbounded empty `Group` accumulation while `held === 0`), guarded `navigator?.sendBeacon` in `defaultBeacon()`, and `.unref?.()`ed `errorTimer`.
2. **`packages/obs/src/gpu.ts`**
   - Guarded missing `device.addEventListener`, missing `device.lost`, and nullish `info` in `watchDevice()`, plus non-thenable `device.popErrorScope()` in `gpuErrorScope()`.
3. **`packages/obs/src/network.test.ts`**
   - Added regression tests covering non-thenable `fetch`, `null`/headerless `Response` on 429, throwing `now()`, backward clock jump backoff recovery, empty `write([], ctx)`, and partial `GPUDevice` mocks in `watchDevice()`/`gpuErrorScope()`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `@arcward/obs` `tsc --noEmit` & `biome check src/`: PASS
- `@arcward/obs` Node Vitest (`src/network.test.ts` + full `@arcward/obs` Node suite): PASS
