# 2026-12-10 — Meteor Shower Polish (`?flags=meteor-shower`, order 350)

**Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)  
**Branch:** `antigravity/feat-render-meteor-shower-polish`  
**Scope:** `packages/render/src/meteor-shower/**` + this log file (strictly disjoint, zero `packages/core` edits).

## What changed

1. **Hardware `shader-f16` with `f32` fallback (`pass.ts`, `meteors.wgsl`):**
   - Added `buildMeteorShowerShaderWgsl(useF16)`, `METEOR_SHOWER_SHADER_WGSL`, and `METEOR_SHOWER_SHADER_F16_WGSL`.
   - Detects `device.features?.has('shader-f16')` in `init()`, tracks `usingF16` / `lastUsedF16` (reset in `destroy()`), and runs palette/color varyings and fragment color math in `msf16`/`msvec3` while keeping world/cylinder/clip/depth/hash math in `f32`.
   - Updated `encode()` to prefer `ctx?.ring ?? this.#ring` and expanded `binding(1)` visibility to `VERTEX | FRAGMENT` for fragment uniform access.
2. **Power-free ionized plasma wake ablation sparkle + hue-preserving HDR cap (`meteors.ts`, `meteors.wgsl`):**
   - Added `METEOR_SHOWER_HDR_CAP = 1.65` packed into `uniforms[10]` (`ms.atmosphere.z`) with hue-preserving radiance clamping in `fs()`.
   - Replaced `paletteId` varying with `phaseSeed` and added a power-free algebraic hash (`msWakeSparkHash`) for subtle ionized wake micro-sparks (`v in (0.12, 0.88) && absU < 0.72`).
   - Zero `pow()`, zero screen-space derivatives, zero `meta:` fields, and strictly ordered `smoothstep(lo < hi)` bounds verified by regex test.
3. **Exact `0`-byte `reducedMotion` freeze (`meteors.ts`, `meteors.wgsl`):**
   - Zeroes `uniforms[1]` (`timeS`) and `uniforms[3]` (`glideRateHz`) when `reducedMotion` is enabled and freezes `driftT = 0.0` in WGSL wake sparkle so frames separated by `+60 s` are byte-for-byte identical.
4. **O'Neill Option A & Option B sky-window awareness (`meteors.ts`):**
   - Exported `isMeteorBlockedByOneillHull(ring, pos)` and added `'oneill-hull'` to `MeteorSkipReason`.
   - Open rings (`ends !== 'caps'`) are never blocked; Option A (`ends === 'caps'`, `bands <= 1`) blocks upper-atmosphere meteors behind the enclosed metal hull; Option B (`bands` even `6` or odd `3` -> `3L+3W` via `windowBandPairCount`/`isOneillWindowStrip` with multi-tile `absS(pos)` + `floorMod`) blocks Land Strips and allows meteors through Glass Window Strips.

## Verification & measurements

- `pnpm exec biome check packages/render/src/meteor-shower`: 0 errors.
- `node tools/check/src/cli.ts`: 17/17 repo checks PASS.
- `pnpm --filter @arcward/render exec tsc --noEmit`: 0 errors.
- `pnpm --filter @arcward/render exec vitest run --project node src/meteor-shower/pass.test.ts src/frame/passes.test.ts`: 9/9 tests PASS (including all existing tests + `f16`/`f32` WGSL guards, Option A/B multi-tile `TILE_BASE_M` tests, `reducedMotion` uniform freeze, and `usingF16` lifecycle).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/meteor-shower/pass.browser.test.ts` (real Apple Metal 3):
  - `1/1` PASS (`285 ms`), `device.pushErrorScope('validation') === null`.
  - Exact `0`-byte `reducedMotion` pixel diff across `+60 s`.
  - Option B Glass Window Strip renders (`sumRgb > 100`), Land Strip skips with `oneill-hull` (`0` draws, `0` pixels).
  - `1080p high` warm frame budget (`isSoftwareWebGpuAdapter`-guarded): `ms = 0.1100`, `normalisedMs = 0.1100`, `runnerFactor = 1.00`, `f16 = true`, `sw = false`.
