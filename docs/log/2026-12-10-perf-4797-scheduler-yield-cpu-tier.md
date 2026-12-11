# 2026-12-10 — `perf-4797-scheduler-yield-cpu-tier` (`Refs #4797`)

- **Tool / Model:** Antigravity (`render-post`, `auto` / Gemini Pro Next)
- **Issue:** Refs `#4797` Slice 1 (Chrome Performance Capabilities: `scheduler.yield()`, `navigator.cpuPerformance` telemetry, progressive Speculation Rules)
- **Branch:** `antigravity/perf-4797-scheduler-yield-cpu-tier` (off `origin/main` `49e36dc87`)

## What Changed

1. **`apps/web/src/skeleton/frame-yield.ts`:**
   - Added `yieldToMain()` preferring `globalThis.scheduler.yield()` (preserving continuation priority while yielding to paint & input to avoid INP / `long-animation-frame` >= 50 ms stalls) with clean macrotask `setTimeout(0)` fallback when unsupported, throwing, or rejecting.
   - Upgraded `yieldAnimationFrame()` to prefer `globalThis.scheduler.yield()` after `requestAnimationFrame` (and when `rAF` is absent) while keeping the `<= 32 ms` background-tab fallback cap and timer cleanup.
2. **`apps/web/src/skeleton/cpu-performance.ts`:**
   - Added `readCpuPerformance(nav?)` reading Chrome's low-entropy `navigator.cpuPerformance` (`0..4` -> `'unknown' | 'low' | 'medium' | 'high' | 'ultra'`) + `hardwareConcurrency` safely without changing `#4603` bare `/` quality defaults.
   - Added idempotent, non-throwing `reportCpuPerformance(opts?)` logging `obs.event('client.cpu_performance', ...)`.
3. **`apps/web/src/skeleton/speculation-rules.ts`:**
   - Added feature-detected (`HTMLScriptElement.supports?.('speculationrules')`) idempotent `<script type="speculationrules">` injector using `textContent` (zero `innerHTML`) for moderate-eagerness `prefetch` (never `prerender`, avoiding duplicate WebGPU/SAB workers) of same-origin `/r/*` and `/w/*` links, respecting `navigator.connection.saveData`, `/admin`, and `?no-speculate=1` / `?speculate=0`.
4. **`apps/web/src/main.ts`:**
   - Wired `reportCpuPerformance()` and `injectSpeculationRules()` right alongside `registerServiceWorker()` after `startSkeleton()`.
5. **`apps/web/src/skeleton/chrome-perf.test.ts`:**
   - Comprehensive unit tests covering `scheduler.yield()` preference + throw/reject/absent fallbacks, `navigator.cpuPerformance` `0..4`/invalid sanitization + `obs.event` emission, and Speculation Rules feature detection, `saveData`, `/admin`, opt-outs, idempotency, and JSON structure.

## Verification

- Verified Biome, TypeScript, `chrome-perf.test.ts --repeats 10` (`6/6` × 10 PASS in `538 ms`), `flags.test.ts`, `bundle-diet.test.ts`, and off-GPU `pnpm check --browser=none` (`pnpm check passed on e996ec50e in 52 s`).
- Full uncached `[chromium-slot]` `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on **`d656077d1`** (merged cleanly with `origin/main` `8afa40e16`, `0` conflicts, `0` non-log code/test delta vs audited `e996ec50e`): **`pnpm check passed on d656077d1 in 51 s`** (`0` cached across all `5/5` Turbo tasks):
  - `19/19` repo checks PASS in `2.9 s`.
  - `@arcward/web`: `lint` (`1,012` files), `typecheck`, `build` (`2,399` modules), `test:node` **`280/280` files / `1,580/1,580` tests** in `14.1 s`.
  - `@arcward/web:test:browser` (`0` cached, `33.0 s`): `chromium-isolated` **`97/97` files / `258/258` tests PASS** + `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` files / `72 passed | 2 skipped (74)` tests PASS**.
