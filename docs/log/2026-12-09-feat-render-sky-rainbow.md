# 2026-12-09 — Physical 42-Degree Primary & 51-Degree Secondary Double Rainbow (`?flags=sky-rainbow`)

- **Tool / Model:** Antigravity (Gemini 4 Neon), worker `bank-lip`
- **Branch:** `antigravity/feat-render-sky-rainbow`
- **Scope:** Strictly inside `packages/render/src/sky-rainbow/**` + this log (`6` brand-new files; zero edits to `packages/core`, `waterfalls/`, `cloud-glory/`, `ice-halo/`, `twilight-arch/`, `axial-beams/`, `alpine-spindrift/`, `coastal-surf/`, `sky/`, or `pnpm-lock.yaml`).

## What was built
1. **`packages/render/src/sky-rainbow/model.ts`**
   - Auto-discovered behind `export const flag = 'sky-rainbow'` at unused `SKY_RAINBOW_PASS_ORDER = PASS_ORDER.clouds + 41` (`351`, cleanly between `meteor-shower` `350` and `starwell-beams` `356`).
   - Computes physical double-rainbow visibility (`computeSkyRainbowStrength`) scaling with atmospheric density, solar visibility, solar elevation in `(0.01, 0.74]` rad (`0.6..42.4°`), and ocean/haze moisture.
   - Strict `0`-draw / `0`-writeBuffer fast-skips on `wrecked`, `vacuum` (`density <= 0.02`), `night` (`sunVisible <= 0.12` or `sunElev <= 0.01 rad`), `high-sun` (`sunElev > 0.74 rad`, where the `42°` primary bow drops below the horizon), `away-from-antisolar` (exact analytical `55° + halfDiagFov` frustum cone check), `inactive`, and `zero-viewport`.
   - Exact left-handed Arcward camera basis matching `packages/render/src/frame/camera.ts` (`camRight = (-sin(yaw), cos(yaw), 0)`), zero per-frame heap allocations, `96 B` uniform layout, WCAG-calm HDR cap (`<= 0.28`), and strict `reducedMotion` freeze (`animTimeS = 0`, `motionScale = 0`).
2. **`packages/render/src/sky-rainbow/sky-rainbow.wgsl` & `pass.ts`**
   - Automatic `shader-f16` (`enable f16;`, `srf16` / `srvec3`) with `f32` fallback via `buildSkyRainbowShaderWgsl`, coalescing into depthless and `hasReadOnlyDepth` `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline` with HiFi-TAA-safe `applySharedColorViewport(shared.encoder, w, h)` using `targets?.internalWidth` / `internalHeight` (never sampling writable depth).
   - Analytic optical model (zero `pow()`, zero derivatives, strictly ascending `smoothstep`):
     - **Primary `42°` bow (`40.5–42.4°`):** Violet/Blue inner -> Green middle -> Yellow -> Red outer.
     - **Supernumerary Airy interference fringes (`38.0–40.3°`):** Subtle pastel interference bands inside the violet edge.
     - **Inner bright disc vs Alexander's dark band (`42.8–49.8°`):** Soft inner scatter (`< 40.5°`) with strict `0`-emission valley between the primary and secondary bows.
     - **Secondary `51°` inverted bow (`50.2–53.1°`):** Red INNER -> Green -> Blue/Violet OUTER at ~38% primary brightness.
     - **Reversed-Z depth attenuation (`textureLoad(depthTex)`):** Near foreground (`< 120 m`, `NEAR_M / depth <= 120`) emits exact `0` RGB; distant valleys (`120..420 m`) fade in smoothly; open sky (`depth <= 1e-6`) receives full optical path.
3. **`packages/render/src/sky-rainbow/{pass.test,pass.browser.test}.ts`**
   - Unit + real Apple Metal 3 WebGPU verification covering all optics, left-handed orientation, foreground occlusion vs distant valley/sky, fast-skips, HiFi-TAA internal viewport coalescing, exact `0`-byte `reducedMotion` freeze, and `isSoftware`-guarded performance budget.

## Verification & Real-GPU Measurements (Apple Metal 3)
- `biome check packages/render/src/sky-rainbow/`: **PASS (4 files, 0 issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (0 errors)**
- `node tools/check/src/cli.ts`: **PASS (15/15)**
- `@arcward/render` Node Vitest (`src/sky-rainbow/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (2/2 files, 6/6 tests)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/sky-rainbow/pass.browser.test.ts`): **PASS (1/1, `231 ms`, `0` GPU validation errors)**
  - `1080p high` warm `Renderer.frame()` CPU: **`0.045 ms`** (`f16 = true`, `sw = false`, `< 0.05 ms` budget, `isSoftware`-guarded)
  - Primary `42°` spectral dispersion (`R > G > B` outer, `B > R` inner), supernumerary inner disc > Alexander's dark band (`mean < 2`), inverted `51°` secondary (`R > B` inner, `B > R` outer), left-handed `+u` limb placement (`rightLimb > 5,000`, `leftMirror == 0`), `< 120 m` (`50 m`) foreground exact `0` RGB occlusion vs `600 m` valley glow, `high-sun`/`vacuum`/`wrecked` `0`-draw skips, and exact `0`-byte `reducedMotion` freeze across `+60 s` all verified.
