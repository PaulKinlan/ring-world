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
   - `recorder.ts`: quantized 10 Hz `GhostRecorder` capped at `MAX_GHOST_SAMPLES = 1800` via 2x interior decimation (normalizing `-0 -> +0` and `wrapAngleRad(-Math.PI) -> Math.PI`), ring-seam shortest-arc `deltaPosS` & `lerpAngleRad` interpolation (`sampleGhostAt`), deterministic Ring-Champion 20-second slalom synthesizer (`synthesizeChampionGhost`), `computeSplitLeadM`, validated JSON export/import codec (`exportGhostJson` / `importGhostJson`), and `try/catch`-isolated private `localStorage` PB persistence (`globalThis.localStorage` accessed inside `try` for sandboxed iframes, `arcward:craft-ghost:pb:v1:<ringKey>`).
   - `render-bridge.ts`: auto-discovered `attachCraftGhostRenderBridge` transferring a dedicated `MessageChannel` port without touching existing files, guarding `!Array.isArray(msg)` / `typeof msg.port?.addEventListener === 'function'` before closing old ports, `Array.isArray(passes)`, guarded `safeRingKey(spec)`, clean `active=false` state on `clear` and unmatched ring replay, sanitizing payloads, and isolating ring switches.
   - `boot.ts` & `apps/web/src/flags/craft-ghost.ts`: lazy-loaded controller (`0` bytes / `0` GPU work on bare `/`, `.then(...).catch(...)` with `obs.error` + port cleanup), collision-free `Shift+R` (`!altKey`, vs `KeyR` in `ring-picker` and `Shift+Alt+R` in `crash-replay`) & pill button mode cycling (`champion` -> `record` -> `pb` -> `off`, post-`stop()` `cycleMode()` guarded), `host` `keydown` `stopPropagation()` (allowing `Escape` & `Shift+R`), `#5106` key guards (`isComposing` / `keyCode === 229`, `isCleanViewActive` checking both `html.aw-clean` and `.aw-ui.aw-clean`, `[aria-modal="true"]:not([hidden])`, `dialog[open]`, Shadow DOM `composedPath()[0]`, editable `activeElement`), `innerHTML`-free pill (`z-index: 15`, discrete `role="status"` `aria-live="polite"` on `labelSpan`, `:focus-visible`, `prefers-reduced-motion`, `forced-colors`, `html.aw-clean` + `body:has(.aw-ui.aw-clean)`), `<style>` & DOM cleanup in `stop()`, and `obs.event` telemetry.
   - Tests: `recorder.test.ts` (including awaited `MessageChannel` `setReducedMotion(true)` + `send`, throwing `localStorage` getter, `-0 -> +0` & `-Math.PI -> +Math.PI`) & `boot.test.ts` (`#5106` guards, `host` `Space` `stopPropagation()`, `modeBtn.click()`, post-`stop()` `cycleMode()`, `<style>` removal, `labelSpan` `aria-live`, awaited bridge tests, and flag `configure`/`apply`).

## Verification

- `pnpm exec biome check apps/web/src/craft-ghost/ apps/web/src/flags/craft-ghost.ts`: PASS (`6` files, `0` errors, `0` warnings).
- `pnpm --filter @arcward/render exec tsc --noEmit` & `pnpm --filter @arcward/web typecheck`: PASS.
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`).
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`151 passed (151)` files, `969 passed (969)` tests, `6.49s`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/craft-ghost/pass.browser.test.ts`: PASS (`1/1`, `164ms`, real Apple Metal 3, prior commit `a0e8740a`, untouched in polish pass).
- `pnpm --filter @arcward/web exec vitest run --project node`: PASS (`129 passed (129)` files, `637 passed (637)` tests).
- `pnpm --filter @arcward/web build`: PASS (`1.15s`).
- `0` edits to existing files (`packages/core`, `index.ts`, `public.ts`, `flags/registry.ts`, `flags/flag-hub.ts`, `workers/render.ts`, `pnpm-lock.yaml`, `.github/` untouched), `0` raw `performance.now()`, `0` `innerHTML`, `0` `.aw-ui[hidden]`.
