# 2026-12-09 — `#1039` `@arcward/perfkit` migration for `address`, `light`, `obs`, and `transport` tests

- **Agent:** `[antigravity render-taa]` (`gemini-4-neon-xhigh`)
- **Branch:** `antigravity/test-1039-address-light-obs-transport-perfkit`
- **Issue:** `Refs #1039` (slice covering `packages/address`, `packages/light`, `packages/obs`, and `packages/transport` `*.test.ts`)

## What was done

Migrated all 5 wall-clock timing budget tests across `packages/address`, `packages/light`, and `packages/obs` onto `measureBudget` from `@arcward/perfkit` (asserting against `normalisedMs` / per-call normalised duration per `AGENTS.md` Rule 9 and logging raw, normalised, and `runnerFactor`), and replaced the remaining non-budget polling/deadline `performance.now()` usages in `packages/obs` and `packages/transport` browser tests with `Date.now()` so zero `*.test.ts` files across these 4 packages call `performance.now()`.

### Files changed

1. `packages/address/src/feature-names.test.ts` — migrated `featureName` 1,000-name budget test to `measureBudget` (`m.normalisedMs < 50`).
2. `packages/light/src/light.test.ts` — migrated `lightAtInto + lightUniforms` 20,000-iter per-frame budget test to `measureBudget` (`normalisedUsPerCall < 100`).
3. `packages/light/src/artificial/artificial.test.ts` — migrated `artificialLightInto + artificialPackUniforms` 20,000-iter per-frame budget test to `measureBudget` (`normalisedUsPerCall < 100`).
4. `packages/obs/src/recorder.test.ts` — migrated `obs.span` 2,000,000-iter budget test to `measureBudget` (`normalisedNs < 500`).
5. `packages/obs/src/hub.browser.test.ts` — replaced `performance.now()` in `until()` polling deadline helper with `Date.now()`.
6. `packages/obs/src/unclean-exit/watch.browser.test.ts` — replaced `performance.now()` in `until()` polling deadline helper with `Date.now()`, and migrated the 200-iter `writeHeartbeatMarker` budget test to `measureBudget` (`normalisedMsPerBeat < 0.5`).
7. `packages/transport/src/channel.browser.test.ts` — replaced `performance.now()` in the 50 ms `TimeoutError` elapsed check with `Date.now()`.
8. `packages/transport/src/snapshot.browser.test.ts` — replaced `performance.now()` in the two stress/drain polling loops with `Date.now()`.

## Measurements & Verification

All commands executed locally after the final edit on Apple Silicon macOS (headless Chromium for browser tests):

- `grep -rn "performance\.now" --include='*.test.ts' packages/address packages/light packages/obs packages/transport`: **0 matches**
- `pnpm exec biome check packages/address packages/light packages/obs packages/transport`: **93 files checked, 0 issues**
- `node tools/check/src/cli.ts`: **passed** (`layers, imports, determinism, task files, wgsl`)
- `TURBO_SCM_BASE=origin/main pnpm turbo run typecheck lint --affected`: **22/22 tasks passed** (`5.3 s`)
- `pnpm --filter @arcward/address exec vitest run --silent=false`: **5/5 files, 91/91 tests passed** (`5.42 s`)
  - `featureName 1,000 names`: `1.53 ms` raw, `1.53 ms` norm (`factor 1.00x`, budget `5 ms`, 10× threshold `< 50 ms`)
- `pnpm --filter @arcward/light exec vitest run --silent=false`: **5/5 files, 35/35 tests passed** (`6.48 s`)
  - `lightAtInto + lightUniforms` (`20,000` iters): `2.327 us/call` raw, `2.014 us/call` norm (`factor 4.56x`, target `< 10 us/call`, 10× threshold `< 100 us/call`)
  - `artificialLightInto + artificialPackUniforms` (`20,000` iters): `1.627 us/call` raw, `0.271 us/call` norm (`factor 6.00x`, target `< 10 us/call`, 10× threshold `< 100 us/call`)
- `pnpm --filter @arcward/obs exec vitest run --silent=false` (`node` + `chromium-isolated`): **12/12 files, 88/88 tests passed** (`2.65 s`)
  - `obs.span, no sink` (`2,000,000` iters): `6.54 ns/call` raw, `6.54 ns/call` norm (`factor 1.00x`, budget `50 ns`, 10× threshold `< 500 ns`)
  - `unclean-exit heartbeat` (`200` iters, Chromium): `0.0047 ms/s` raw, `0.0047 ms/s` norm (`factor 1.00x`, budget `0.05 ms/s`, 10× threshold `< 0.5 ms/s`)
- `pnpm --filter @arcward/transport exec vitest run --silent=false` (`node` + `chromium-isolated`): **8/8 files, 39/39 tests passed** (`1.79 s`; `[snapshot stress, shared=true] reads=15216 torn=0 distinct=7278`)
- `pnpm --filter @arcward/transport exec vitest run -c vitest.copy.config.ts --passWithNoTests --silent=false` (`chromium`): **4/4 files, 25/25 tests passed** (`1.41 s`; `[snapshot stress, shared=false] writes=5000 reads=5000 torn=0 distinct=5000`)

## Left unfinished

None for these 4 packages; other packages under `#1039` are handled by separate PRs.
