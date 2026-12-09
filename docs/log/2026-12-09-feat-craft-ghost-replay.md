# Flycycle / Ship Ghost Telemetry Replay & Personal-Best Ghost Beacon (`?flags=craft-ghost`)

**Who:** `[antigravity hydrogen-l-tf-high]`
**Issues:** `Refs #331, #1115`
**Branch:** `antigravity/feat-craft-ghost-replay`

## Summary of Changes

1. **WebGPU Holographic Ghost & Wake Trail Pass (`packages/render/src/craft-ghost/`):**
   - `trail.ts`: zero-allocation back-to-front ghost silhouette + up to 32 trailing wake node packer (`packGhostInto`, `MAX_GHOST_TRAIL_POINTS = 32`, `MAX_GHOST_INSTANCES = 33`, `GHOST_UNIFORM_BYTES = 1,120 B`, `GHOST_MAX_DISTANCE_M = 45_000`) wrapping across the `s = 0` ring seam via `deltaPosS` + `cylinderCamRelPos`.
   - `ghost.wgsl`: composed with `FRAME_UNIFORMS_WGSL`; translucent emerald-cyan (`pb`) and solar-gold (`champion`) holographic craft silhouette, rising beacon spire, and fading diamond wake chevrons with reversed-Z `depthTex` terrain occlusion, `reducedMotion` calm alpha, `safeGhostNorm3` zero-length guard, and `0` `pow()`.
   - `pass.ts`: auto-discovered `CraftGhostPass` (`flag = 'craft-ghost'`, `order = PASS_ORDER.clouds + 24 = 334`) coalescing into `sharedColorPass` or standalone `try/finally` depthless render pass with `#initToken` async fences, `0` GPU work/allocs when dormant/empty, and idempotent `destroy()`.
   - Tests: `pass.test.ts` (`2/2` Node) & `pass.browser.test.ts` (`1/1` Chromium Metal 3 real-GPU pixel render).

2. **Flight Recorder, Benchmark Ghost Synthesizer & Bridge (`apps/web/src/craft-ghost/`, `apps/web/src/flags/craft-ghost.ts`):**
   - `recorder.ts`: quantized 10 Hz `GhostRecorder` capped at `MAX_GHOST_SAMPLES = 1800` via 2x interior decimation, ring-seam shortest-arc `deltaPosS` & `lerpAngleRad` interpolation (`sampleGhostAt`), deterministic Ring-Champion 20-second slalom synthesizer (`synthesizeChampionGhost`), `computeSplitLeadM`, validated JSON export/import codec (`exportGhostJson` / `importGhostJson`), and `try/catch`-isolated private `localStorage` PB persistence (`arcward:craft-ghost:pb:v1:<ringKey>`).
   - `render-bridge.ts`: auto-discovered `attachCraftGhostRenderBridge` transferring a dedicated `MessageChannel` port without touching existing files, sanitizing payloads, isolating ring changes, and replaying on `onPasses`.
   - `boot.ts` & `apps/web/src/flags/craft-ghost.ts`: lazy-loaded controller (`0` bytes / `0` GPU work on bare `/`), `Shift+R` & pill button mode cycling (`champion` -> `record` -> `pb` -> `off`) guarded by `#5106` rules (`isComposing`, `[aria-modal="true"]:not([hidden])`, `dialog[open]`, Shadow DOM `composedPath()[0]`, `host.contains`), `innerHTML`-free `aria-live="polite"` split-delta pill (`:focus-visible`, `prefers-reduced-motion`, `forced-colors`, `.aw-clean`), and `obs.event` telemetry.
   - Tests: `recorder.test.ts` (`2/2` Node).

## Verification

- `pnpm --filter @arcward/render lint` & `pnpm --filter @arcward/web lint` (`biome check .`): PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/render typecheck` & `pnpm --filter @arcward/web typecheck`: PASS.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`151 passed (151)` files, `969 passed (969)` tests, `5.32s`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/craft-ghost/pass.browser.test.ts`: PASS (`1/1`, `164ms`, real Apple Metal 3).
- `pnpm --filter @arcward/web exec vitest run --project node`: PASS (`128 passed (128)` files, `633 passed (633)` tests, `7.07s`).
- `pnpm --filter @arcward/web build`: PASS (`653ms`).
- `0` edits to existing files (`packages/core`, `index.ts`, `public.ts`, `flags/registry.ts`, `flags/flag-hub.ts`, `workers/render.ts`, `pnpm-lock.yaml`, `.github/` untouched), `0` raw `performance.now()`, `0` `innerHTML`.
