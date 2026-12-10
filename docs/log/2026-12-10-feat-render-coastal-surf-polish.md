# 2026-12-10 — M3 Coastal Surf & Sunlit Sea-Spray (`?flags=coastal-surf`) Render Pass Polish

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-coastal-surf-polish`
- **Scope:** Strictly `packages/render/src/coastal-surf/{placement.ts,coastal-surf.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log file. Zero changes to `packages/core`, `packages/render/src/index.ts`, any other pass, or `pnpm-lock.yaml`.

## What Changed

1. **Defaulted O'Neill Option B (`3L+3W`) multi-tile `absS(pos)` window safety (`placement.ts`):**
   - Added `coastalSurfOneillBandPairCount(ring)` normalizing even `bands: 6 -> 3`, odd `bands: 3 -> 3`, and omitted/non-finite `bands` on `ends: 'caps'` + `generator: 'oneill-banded-v1'` -> `3` pairs (while keeping explicit Option A `bands: 1` and open rings at `0`), and `isCoastalSurfPosInOneillWindow(ring, pos)` using `absS(pos)` + `floorMod`.
   - Wired `coastalSurfOneillBandPairCount` into `isInOneillWindowExclusion`, `rebuildShorelineCache`, and the shoreline cache key (`cachedRingBands`) so switching between Option A and defaulted Option B invalidates the probe cache and never places surf ribbons on glass window bays.
2. **Hue-preserving finite HDR cap & `f16` pre-cast safety (`coastal-surf.wgsl`, `placement.ts`, `pass.ts`):**
   - Added `COASTAL_SURF_HDR_CAP = 2.4` (`CS_HDR_CAP`) and `csClampHdr(rgb, cap)` with `[0.0, 64.0]` pre-cast clamp before `csf16` conversion, replacing per-channel `min()` clipping so sunlit foam preserves hue and remains finite under extreme radiance.
   - Applied `csClampHdr` and bounded `csf16` alpha clamp (`[0.0, 0.92]`) at the single `fs()` exit while keeping wave crest/Gaussian `exp()` and cylindrical geometry strictly `f32`.
   - Exported `COASTAL_SURF_SHADER_F16_WGSL`, `deviceHasShaderF16`, named + default `createCoastalSurfPass(opts?)`, and standardized `usingF16` + `lastUsedF16` telemetry (both reset cleanly in `destroy()`, alongside existing `useF16`).
3. **Zero wasted GPU writes on invalid standalone encoders & exception-safe nested `try/finally` (`pass.ts`, `pass.test.ts`):**
   - Moved `!canCoalesce && typeof ctx.encoder.beginRenderPass !== 'function'` validation ahead of `device.queue.writeBuffer` and `createBindGroup`, eliminating wasted GPU uploads on invalid standalone encoders.
   - Resolved `ctx?.ring ?? this.#ring` in `encode()` and pinned nested `try/finally` view cleanup (`#color.view` and `#depth.view` cleared even when `rp.end()` throws) in Node tests.
4. **Software-adapter-guarded Metal 3 WebGPU test (`pass.browser.test.ts`):**
   - Replaced `adapter?.info?.isFallbackAdapter` with `isSoftwareWebGpuAdapter(adapter)` from `../testing/software-adapter.ts`, verified `usingF16`/`lastUsedF16` on Metal 3, verified defaulted Option B (`bands: undefined`, `oneill-banded-v1`) skips glass window strips with `0 px`, and verified `destroy()` resets `usingF16`/`lastUsedF16`.

## Measurements & Verification

- `./node_modules/.bin/biome check packages/render/src/coastal-surf/`: 4 files, 0 issues
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: `17/17 PASS`
- `@arcward/render` Node Vitest (`src/coastal-surf/pass.test.ts`): `6/6 PASS` (`15 ms`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/coastal-surf/pass.browser.test.ts`): `1/1 PASS` (`197 ms`, `0` GPU validation errors, `1080p high` warm frame CPU `0.080 ms` vs `12 ms` budget, `120` instances, `f16 = true`, `cacheHit = true`, `sw = false`, exact `0`-byte `reducedMotion` freeze across `+60 s`, explicit + defaulted Option B glass skip `0 px` + land draw).
