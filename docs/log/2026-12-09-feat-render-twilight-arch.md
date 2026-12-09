# 2026-12-09 — Belt of Venus Antitwilight Arch & Deep-Night Zodiacal Light (`?flags=twilight-arch`)

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-twilight-arch`
- **Flag:** `?flags=twilight-arch` (default OFF; zero impact on default frames)
- **Owned files:** `packages/render/src/twilight-arch/**` + this log file (100% file-disjoint; zero edits to `packages/core`, `sky/`, `terrain/`, `horizon-skirt/`, `axial-beams/`, `cloud-glory/`, `galactic-band/`, `noctilucent/`, `ice-halo/`, or `pnpm-lock.yaml`).

## What was built

Added a self-contained, auto-discovered fullscreen sky pass (`TwilightArchPass`, `order = 341 = PASS_ORDER.clouds + 31`, strictly after `RimAuroraPass` 340 and before `ArchSunbeamsPass` 342):

1. **Strict `0`-Draw Fast-Skip Gates & Left-Handed Arcward Camera Basis (`model.ts`):**
   - Returns `active: false` (`0` GPU draws) on closed O'Neill cylinders (`ends === 'caps'` -> `'cylinder'`), airless worlds (`density <= 0.02` -> `'vacuum'`), `wrecked` worlds, and bright midday (`sunElev > 0.14 rad` -> `'daylight'`).
   - Packs exact left-handed Arcward camera basis matching `packages/render/src/frame/camera.ts` verbatim (`camRight = (-sin(yaw), cos(yaw), 0)` -> `(0, 1, 0)` at `yaw = 0`), anti-solar horizontal/3D axes, per-ring deterministic ecliptic plane normal (`48°..74°` inclination), and `112 B` zero-allocation uniforms.
2. **Open-Sky Depth-Gated Dual Regimes with `shader-f16` + `f32` Fallback (`twilight-arch.wgsl`, `pass.ts`):**
   - Strictly open-sky depth-gated (`sceneDepth > 1e-6` in reversed-Z returns `vec4(0.0)`), guaranteeing exact `0`-pixel bleed onto terrain peaks and silhouettes.
   - Automatic `shader-f16` (`enable f16;`) with seamless `f32` fallback, coalescing into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline` (never sampling writable depth), dynres-safe `internalWidth`/`internalHeight` viewport.
   - **Dawn/Dusk Twilight (`-0.14 <= sunElev <= 0.14 rad`):** warm rose-pink **Belt of Venus** (`0..14°` above the anti-solar horizon) arching cleanly over the cool slate-indigo **Antitwilight Shadow Arch** whose height rises as the sun sinks.
   - **Deep Night / Archlight (`sunElev < -0.10 rad`):** pearlescent ecliptic **Zodiacal Light** cone tapering smoothly up from the horizon + delicate oval **Gegenschein** counterglow knot.
   - Zero `pow()`, zero fragment derivatives, WCAG-calm `0.18` HDR additive cap, and exact `0`-byte `reducedMotion` freeze.

## Verification & Measurements

- **Biome check:** `pnpm exec biome check packages/render/src/twilight-arch/` — 5 files checked, 0 issues.
- **Typecheck:** `pnpm --filter @arcward/render exec tsc --noEmit` — 0 errors.
- **Repo static checks:** `node tools/check/src/cli.ts` — 15/15 PASS.
- **Node unit tests:** `pnpm --filter @arcward/render exec vitest run --project node src/twilight-arch/pass.test.ts src/frame/passes.test.ts` — **2/2 files, 7/7 PASS** (`packTwilightArchInto = 958.5 ns/frame` vs `< 0.05 ms` budget).
- **Real Apple Metal 3 Chromium WebGPU tests:** `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/twilight-arch/pass.browser.test.ts` — **1/1 file, 2/2 PASS (`180 ms`)**:
  - Dawn/Dusk Belt of Venus renders warm rose-pink band (`R > G`, `total > 250`) above cool Antitwilight Arch (`lastRegime === 'twilight'`).
  - Deep-night Zodiacal Light & Gegenschein renders distinct pearlescent glow (`B >= R`, `total > 100`, `maxByteDiff > 5`, `lastRegime === 'zodiacal'`).
  - `reducedMotion = true` freezes frames across `+60 s` to exact `0`-byte diff.
  - Midday, closed O'Neill cylinder, and vacuum fast-skip with strict `0` draws and `0` pixels.
  - Opaque terrain silhouette depth (`depth = 0.25`) yields exact `0`-pixel bleed.
  - `1080p high` warm encode CPU `p50 = 0.0150 ms` (`f16=true`, `sw=false` — 3.3× under `< 0.05 ms` real Metal 3 budget), `0` GPU validation errors.
