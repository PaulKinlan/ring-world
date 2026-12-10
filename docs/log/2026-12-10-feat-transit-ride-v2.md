# 2026-12-10 — M4 Transit Ride v2 (`?flags=transit`): Under-Floor Tube Bulkhead Ribs, Overhead Skylight Domes, Floor Maglev Rails, Rim-Wall Vacuum Track Pylons, `shader-f16` & Standalone Viewport Hardening

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-transit-ride-v2`
- **Scope:** Strictly `packages/render/src/transit-ride/{transit-ride.wgsl,pass.ts,transit-ride.test.ts,pass.browser.test.ts}` + this log file. Zero edits to `packages/core`, `apps/`, other passes, or `pnpm-lock.yaml`.

## Summary of Changes

1. **M4 Under-Floor Evacuated Tube & Rim-Wall Express Visual Upgrade (`transit-ride.wgsl`):**
   - **Under-Floor Evacuated Tube (`!isRim`):**
     - Periodic perspective builder-alloy bulkhead ribs receding down the tunnel at compressed velocity (`zDepth = 1.85 / max(r, 0.34)`), adapting cleanly to closed O'Neill cylinder alloy tint (`isCylinder > 0.5`).
     - Overhead arched skylight dome bays across the upper crown (`p.y > 0.16`) illuminated by the WCAG-clamped passing day/night shadow-square bands (`sunVis` + `bandWave`).
     - Twin lower-floor inductive maglev guide-rails streaming beneath the transit pod (`p.y < -0.18`).
   - **Anti-Spinward Rim-Wall Express (`isRim`):**
     - Twin rim-wall vacuum track guide pylons sweeping past along the lower-side horizon (`p.y < 0.14 && abs(p.x) > 0.36`).
     - Enhanced weightless zero-G upper arch crown glow (`weightlessFactor > 0.01`).
   - **Accessibility & Safety:**
     - Strict WCAG 2.3.1 flicker ceiling preserved (`<= 2.5 Hz` normal / `<= 1.5 Hz` reduced motion), hue-preserving HDR cap (`TR_HDR_CAP = 0.42`), unobstructed center sightline (`r < 0.34`), and exact `0`-byte frame freeze across `+60 s` under `reducedMotion` (`animTimeS = 0`).
     - Zero `pow()`, zero screen-space derivatives, strict `smoothstep(lo < hi)`.
2. **Dual `shader-f16` + `f32`, Zero-Alloc 144 B Packing & Standalone Viewport Fix (`pass.ts`):**
   - Added `buildTransitRideShaderWgsl(useF16)` + `TRANSIT_RIDE_SHADER_F16_WGSL` (`enable f16;` + `tr_f`/`tr_v2`/`tr_v3` aliases) and automatic `device.features?.has?.('shader-f16')` selection (`usingF16` telemetry flag, reset on `destroy()`).
   - Packed all 4 v2 channels (`skylightGain`, `isCylinder`, `ribGain`, frozen `animTimeS`) into the 4 unused `.w` floats of the existing 144-byte (`36 × f32`) uniform buffer — zero extra bytes, zero per-frame allocations.
   - Added `applySharedColorViewport(rp, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)` on the standalone `beginRenderPass` fallback (`pr-quality-guards` compliant!), added `!ctx.frameUniforms` early-return guard, and used `ctx.ring ?? this.#ring` in `encode()`.
3. **Tests (`transit-ride.test.ts`, `pass.browser.test.ts`):**
   - Added unit assertions for `shader-f16` selection & WGSL hygiene, v2 uniform packing (`skylightGain`, `isCylinder`, `ribGain`, frozen `animTimeS`), standalone `applySharedColorViewport`, and `!ctx.frameUniforms` skip.
   - Added real Apple Metal 3 WebGPU assertions for overhead skylight crown + lower-floor maglev rail rendering, exact `0`-pixel center sightline clarity, exact `0`-byte `reducedMotion` freeze across `+60 s`, and `isSoftwareWebGpuAdapter`-guarded `measureBudget`.

## Verification
- `biome check packages/render/src/transit-ride`: **PASS (`6` files, `0` issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `node tools/check/src/cli.ts`: **0 errors in `packages/render/src/transit-ride/**`** (incl. `pr-quality-guards`)
- `@arcward/render` Node Vitest (`src/transit-ride/transit-ride.test.ts`, `src/transit-ride/workbench.test.ts`, `src/frame/passes.test.ts`): **PASS (`3/3` files, `14/14` tests)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/transit-ride/pass.browser.test.ts src/frame/coalesce.browser.test.ts`): **PASS (`2/2` files, `4/4` tests, `2.10 s`, `0` GPU validation errors)**
  - `warm frame encode`: `best = 0.130 ms`, `normalised = 0.130 ms` (`factor = 1.00`, `f16 = true`, `sw = false`)
