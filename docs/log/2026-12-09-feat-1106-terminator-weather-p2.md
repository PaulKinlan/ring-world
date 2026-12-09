# 2026-12-09 — Ringworld Shadow-Square Terminator Microclimate PR 2/2 (`Closes #1106`, `@arcward/render` + `@arcward/web`)

- **Agent:** `[antigravity gemini-4-neon-xhigh]` (swarm worker `light`)
- **Task / Issue:** `docs/tasks/terminator-microclimate.md`, `Closes #1106` (PR 2/2, following merged `PR #1164` PR 1/2)
- **Branch:** `antigravity/feat-1106-terminator-weather-p2`

## What changed

1. **Auto-discovered fullscreen depth-aware WebGPU render pass (`packages/render/src/weather-terminator/`):**
   - `config.ts` & `config.test.ts`: allocation-free visual parameter solver (`evaluateTerminatorVisualInto`, `packTerminatorVisualUniforms`, `64 B` uniform block) covering `squares`, `orbital`, and `artificial` (`axis-line` + `track-sun` with brownout-flicker rejection and `repairedMask`), zeroing cleanly in vacuum, above atmospheric ceiling, and at noon/midnight.
   - `weather-terminator.wgsl`: fullscreen 3-vertex triangle pass using `FRAME_UNIFORMS_WGSL` + `DEPTH_RECONSTRUCT_WGSL` and explicit reversed-Z `textureLoad(depthTex, ...)` (zero `depthStencilAttachment`, zero fragment derivatives `fwidth`/`dpdx`/`dpdy`, zero sky bleed when `depth <= 1e-6`). Computes closed-form exponential height-slab dawn mist integral, grazing specular near-ground dew glint, and wind-advected dusk cooling haze wisps in premultiplied alpha-over HDR (`rgba16float`).
   - `pass.ts` & `pass.browser.test.ts`: auto-discovered strictly behind `export const flag = 'terminator-weather'` at `PASS_ORDER.clouds + 15` (`325`), coalescing into depthless `sharedColorPass` on TBDR GPUs (with safe standalone fallback when `hasDepth = true`) and fast-path skipping (`0` draws, `0.000 ms` GPU) at noon, midnight, and vacuum.
2. **Lazy web flag & WCAG 2.2 AA directional caption bridge (`apps/web/src/flags/terminator-weather.*`, `apps/web/src/weather-terminator/boot.ts`):**
   - `apps/web/src/flags/terminator-weather.ts`: strictly lazy dynamic `import('../weather-terminator/boot.ts')` (`0` bytes / `0 ms` on default pages; `boot` chunk `1.61 kB` gzip only when `?flags=terminator-weather` is present).
   - `apps/web/src/weather-terminator/boot.ts`: wires `@arcward/sim`'s `evaluateTerminatorMicroclimateInto` (merged in `PR #1164`), `@arcward/worldgen` `climateInto` (cached per `250 m` travel cell), `sim` view/repairs/ring-change events, low-frequency `obs.event('weather_terminator.web.phase', { phase })` on transitions only, and WCAG 2.2 AA directional `AUDIO_SOUNDSCAPE_CUE_EVENT` captions (`Dawn mist rising`, `Dusk cooling gusts`, pan derived from incoming `(gustS, gustU)` vs camera yaw).
   - `terminator-weather.test.ts` & `terminator-weather.browser.test.ts`: Node + Chromium unit/DOM/dynamic-import tests.
3. **Task spec update (`docs/tasks/terminator-microclimate.md`):**
   - Updated `owns:` and PR 2/2 summary to match the standalone `packages/render/src/weather-terminator/**` pass.

## Verification & measurements

All checks run on final code after merging `origin/main` (including `PR #1164`):

- `pnpm -s turbo run typecheck lint --affected`: `4/4` PASS (`@arcward/render` `365/365` `0`, `@arcward/web` `221/221` `0`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`).
- `pnpm --filter @arcward/render exec vitest run --project node src/weather-terminator/config.test.ts`: `2/2` PASS (`234 ms`).
- `pnpm --filter @arcward/web exec vitest run --project node`: `58/58` files (`293/293` tests, including `terminator-weather.test.ts` `2/2`) PASS (`9.64 s`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/weather-terminator/pass.browser.test.ts`: **`3/3` PASS** (`1.61 s`, `apple · metal-3`, `0` GPU validation errors, `0` sky bleed, `lastCoalesced === true`, warm frame CPU `@arcward/perfkit` `measureBudget` **`0.140 ms`** normalised `1.00x` vs `0.5 ms` budget).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/terminator-weather.browser.test.ts`: **`1/1` PASS** (`2.01 s`, real DOM captions + lazy `flag.apply()` import/cleanup).
- `pnpm --filter @arcward/web build`: `495` modules built in `593 ms`.

## Notes

- Zero edits to `packages/core`, `pnpm-lock.yaml`, or any existing render pass; strictly behind `?flags=terminator-weather` (`OFF` by default); zero raw `performance.now()` calls in `*.test.ts`.
