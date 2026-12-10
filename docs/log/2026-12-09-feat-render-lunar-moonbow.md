# 2026-12-09 — Archlight & Nocturnal Moonbow (`?flags=lunar-moonbow`, order `388`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm builder `bank-lip`)
- **Branch:** `antigravity/feat-render-lunar-moonbow`
- **Owned files (`7` brand-new files; zero edits outside owned paths):**
  - `packages/render/src/lunar-moonbow/types.ts`
  - `packages/render/src/lunar-moonbow/model.ts`
  - `packages/render/src/lunar-moonbow/lunar-moonbow.wgsl`
  - `packages/render/src/lunar-moonbow/pass.ts`
  - `packages/render/src/lunar-moonbow/pass.test.ts`
  - `packages/render/src/lunar-moonbow/pass.browser.test.ts`
  - `docs/log/2026-12-09-feat-render-lunar-moonbow.md`

## What Was Built

1. **Auto-discovered nocturnal atmospheric spectacle (`?flags=lunar-moonbow`, unused `order = PASS_ORDER.clouds + 78 = 388`):**
   - Renders a silvery-pearlescent nocturnal **Moonbow / Archlight Bow** arcing opposite the bright overhead sunlit Ringworld arch / nocturnal light source during local night (`sunElevRad < -0.02`, smoothly ramping across `-0.02 .. -0.14`).
   - Primary `41.55°` luminous moonlit-silver core (`~72%`) with whisper-soft pastel dispersion rims (pale rose outer, pearl-mint core, opalescent ice-violet inner), subtle scotopic inner-disc veil, clean Alexander's dark band contrast, and ghostly `51.45°` inverted secondary arc.
2. **Dual-habitat support (`open-ring` & `oneill-option-b`):**
   - Open rings (`ends !== 'caps'`) receive archlight from the opposite sunlit arch limb.
   - Closed O'Neill Option B cylinders (`ends === 'caps'` with `windowBandPairCount(ring) >= 1`, normalizing both even `6` and odd `3` bands) evaluate an analytic cylinder barrel vs. end-cap mask (`lmOptionBSkyMask`) on open-sky rays so opaque end-cap discs receive exact `0` open-sky moonbow glow while transparent `60°` glass window bays and distant interior air paths glow naturally.
   - Closed O'Neill Option A opaque cylinders (`ends === 'caps'`, `bandPairs === 0`) fast-skip with `0` draws (`'option-a'`).
3. **Strict `0`-draw / `0`-`writeBuffer` skip gates & zero-allocation packing:**
   - Fast-skips `'disabled'`, `'daylight'` (`sunElevRad >= -0.02`), `'dry-clear'` (arid generators `desert-dunes-v1` / `salt-flats-v1` / `mesa-buttes-v1` / `volcanic-caldera-v1`, dry air `> 2400 m`, or humidity `< 0.12`), `'vacuum'` (`density <= 0.02`), `'wrecked'`, `'option-a'`, `'zero-viewport'`, `'invalid-view'`, and `'away'` (camera looking away from the `55.8°` anti-light cone).
4. **GPU efficiency, depth awareness & accessibility:**
   - Single draw call (`draw(3, 1)`), automatic `shader-f16` (`lmf16`/`lmvec3`) + `f32` fallback, angular & horizon early-outs BEFORE `textureLoad(depthTex)`.
   - Reversed-Z depth-aware sky/mist fade: crisp nearby foreground terrain (`<= 110 m`) emits exact `0` RGB; distant misty valleys (`110..380 m`) transition smoothly; open sky receives full optical path.
   - Coalesces cleanly into depthless and `hasReadOnlyDepth` `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline` with HiFi-TAA dynres-safe `applySharedColorViewport`, standalone fallback (`try/finally`), `setRing()`, stale `#initToken` guard, clean `destroy()`.
   - Zero `pow()`, zero screen-space derivatives, all `smoothstep(lo < hi)`, WCAG-calm additive HDR cap (`<= 0.22`), exact `0`-byte & `0`-px `reducedMotion` freeze (`animTimeS === 0`, `motionScale === 0`).

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS (`16/16` checks incl. `wgsl`, `layers`, `exports`, `perf-now`, `test-hygiene`)**
- `./node_modules/.bin/biome check packages/render/src/lunar-moonbow/`: **PASS (`5` files, `0` issues)**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/render` Node Vitest (`src/lunar-moonbow/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (`2/2` files, `7/7` tests)**
  - Warm CPU packing (`packLunarMoonbowInto`): **`0.0026 ms/frame`** (budget `< 0.05 ms/frame`).
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/lunar-moonbow/pass.browser.test.ts`): **PASS (`1/1` file, `3/3` tests in `72 ms`, `0` GPU validation errors)**
  - Verified open-ring & O'Neill Option B (`6` bands -> `3` pairs) pearlescent moonbow radiance, live `Renderer` coalescing (`lastCoalesced === true`), reversed-Z near-terrain occlusion (`<= 110 m -> 0 px`), exact `0`-px `reducedMotion` freeze (`+45 s`), daylight `0`-draw/`0`-px skip.
  - **`1080p high` warm CPU encode (`f16=true, coalesced=true, software=false`):** **`p50 = 0.0100 ms`** (`<= 0.15 ms` budget; `isSoftwareWebGpuAdapter`-guarded).
