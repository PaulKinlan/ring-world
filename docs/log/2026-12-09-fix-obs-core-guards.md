# 2026-12-09 — Harden `@arcward/obs` core hub, recorder, batch, scrub, consent, hist, browser-sources & sinks

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/fix-obs-core-guards`
- **Scope (16 files, strictly leaving `sinks/network.ts`, `gpu.ts`, `network.test.ts` untouched for PR #2002; zero `packages/core` or lockfile edits):**
  - `packages/obs/src/hub.ts`
  - `packages/obs/src/batch.ts`
  - `packages/obs/src/recorder.ts`
  - `packages/obs/src/scrub.ts`
  - `packages/obs/src/hist.ts`
  - `packages/obs/src/consent.ts`
  - `packages/obs/src/browser-sources.ts`
  - `packages/obs/src/sinks/console.ts`
  - `packages/obs/src/sinks/user-timing.ts`
  - `packages/obs/src/hub.test.ts`
  - `packages/obs/src/batch.test.ts`
  - `packages/obs/src/recorder.test.ts`
  - `packages/obs/src/scrub.test.ts`
  - `packages/obs/src/hist.test.ts`
  - `packages/obs/src/browser-sources.test.ts`
  - `docs/log/2026-12-09-fix-obs-core-guards.md`

## What changed

- **`recorder.ts`**:
  - Fixed `errorRecord()` crash on `Object.create(null)` / throwing `toString()` / throwing `Error` getters (`safeToString()` fallback + per-property `try/catch`).
  - Fixed backward-clock lockout in `flushObs()` histogram flush interval (`now < lastHistFlush || now - lastHistFlush >= HIST_FLUSH_MS`).
  - Isolated `local(records)` delivery throws in `deliver()` and guarded nullish `opts` in `initObs()`.
- **`batch.ts`**:
  - Guarded non-string `utf8Length()`, non-string `msg`/`stack` in `shrink()`, and nullish/non-array `records` in `takeNextBatch()`/`splitBatches()`.
  - Skipped nullish record holes in `splitBatches()` (matching `takeNextBatch()`, closing `"null"` serialization into collector batches).
- **`scrub.ts` & `consent.ts`**:
  - Guarded non-string inputs in `scrubText()`, `scrubUrl()`, `scrubContextAddress()`, `scrubStack()`, and `applyTelemetryQuery()`.
  - Guarded nullish `env` and non-string `cookie` in `telemetryEnabled()`, plus nullish/non-bigint/non-finite fields in `seedAddress()`.
- **`hub.ts` & `hist.ts`**:
  - Guarded nullish `opts`/`opts.ctx`/`ports`/`port`/`sink`/record holes, handled non-finite `t` in `ctxAt()`, isolated per-port `p.onmessage = null` in `stop()`, added `.unref?.()` on hub flush interval, guarded `addEventListener`/`document` availability, and guarded non-finite `i` in `bucketLow()`.
- **`browser-sources.ts`, `sinks/console.ts`, `sinks/user-timing.ts`**:
  - Fixed backward-clock LOAF throttle lockout (`now < loafWindow || now - loafWindow > 60_000`), isolated `reportData()` `toJSON()`/`String(v)` throws and observer teardown throws, wrapped `measureUserAgentSpecificMemory()` in `Promise.resolve(...)` + `.unref?.()`.
  - Wrapped `consoleSink()` `groupCollapsed`/`groupEnd` in `try/finally` with finite number formatting.
  - Clamped negative/non-finite `start`/`duration` and isolated per-record `measure`/`mark`/`clearMeasures` throws in `userTimingSink()`.

## Verification

- `pnpm exec biome check` (`15` files): **PASS** (`0` issues).
- `pnpm --filter @arcward/obs exec tsc -p tsconfig.json --noEmit`: **PASS**.
- `node tools/check/src/cli.ts`: **PASS**.
- `pnpm --filter @arcward/obs exec vitest run --project node src/{hub,batch,recorder,scrub,hist,browser-sources,index}.test.ts`: **7/7 files, 65/65 tests PASS** (`508 ms`; `obs.span, no sink: 6.06 ns/call` vs `50 ns` budget).
