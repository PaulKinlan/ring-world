# Session log: speed up disjoint `@arcward/web` browser suites (`2026-12-09`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/perf-web-browser-tests-speedup`
- **Issue / Refs:** `Refs #2059, #2075`

## Summary

Accelerated the four slowest disjoint `apps/web/src/**/*.browser.test.ts` suites without weakening assertions or touching any excluded/contended test files:

1. `apps/web/src/app.browser.test.ts`:
   - Added a `makeProtocolWorkers()` helper (`PROTOCOL_VERSION` `init -> ready` and `setRing -> firstFrame`) for the three main-thread protocol/cookie/quality unit-integration tests (`telemetry=off`, `?q=low` — which still invokes real `new Renderer(...).resize(...)` after checking `startApp` messages — and `?q=ultra` invalid-tier fallback).
   - Kept real `defaultWorkers` (`genWorkers: 2` where `'gen0', 'gen1'` are asserted, and `genWorkers: 1` + `quality: 'low'` where full 2-worker high-res generation is not under test) and tightened `until()` poll interval from `25 ms` to `10 ms`.
2. `apps/web/src/mobile/integration.browser.test.ts`:
   - Set `genWorkers: 1, quality: 'low'` on `boot()` for the phone slice + laptop regression tests, adjusted `touchDrag` hold durations from `700 ms` to `400 ms` (verified reliably > `0.5 m` walking displacement on both isolated and copy configs), tightened `until()` poll interval (`20 ms -> 10 ms`), and replaced fixed `sleep(300)` in `laptopPage()` with awaiting `p.sk.app.firstFrame` + two `requestAnimationFrame` paints.
3. `apps/web/src/flags/ui-onboarding-and-privacy.browser.test.ts`:
   - Tightened `vi.waitFor` polling intervals (`20 ms` / default `50 ms` -> `10 ms`) for HUD mount, mode panel mount, mobile-menu button, and repair button checks.
4. `apps/web/src/flags/instant-class-switch.browser.test.ts`:
   - Set `genWorkers: 1` and `quality: 'low'` in the flag boot harness (still exercises full live sim + render + worldgen workers).

## Measurements (`apps/web`, Vitest Playwright Chromium)

| Suite | Baseline (`chromium-isolated`) | Post-edit (`chromium-isolated`) | Post-edit (`vitest.copy.config.ts`, `chromium`) |
| --- | ---: | ---: | ---: |
| `src/app.browser.test.ts` (`8` tests) | `7,109 ms` | `3,776 ms` (`1.88x` faster) | `4,859 ms` |
| `src/mobile/integration.browser.test.ts` (`2` tests) | `7,337 ms` | `5,376 ms` (`1.36x` faster) | `5,438 ms` |
| `src/flags/ui-onboarding-and-privacy.browser.test.ts` (`10` tests) | `3,970 ms` | `2,745 ms` (`1.45x` faster) | `4,174 ms` |
| `src/flags/instant-class-switch.browser.test.ts` (`2` tests) | `2,370 ms` | `2,292 ms` | `3,619 ms` |
| **Combined 4-suite sum (wall time)** | **`20,786 ms`** | **`14,189 ms`** (`-31.7%`, `7.62s` parallel wall) | **`18,090 ms`** (`7.58s` parallel wall) |

## Verification

- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/mobile/integration.browser.test.ts src/app.browser.test.ts src/flags/instant-class-switch.browser.test.ts src/flags/ui-onboarding-and-privacy.browser.test.ts`: **PASS** (`4/4` files, `22/22` tests, `7.62s`).
- `pnpm --filter @arcward/web exec vitest run -c vitest.copy.config.ts --project chromium src/mobile/integration.browser.test.ts src/app.browser.test.ts src/flags/instant-class-switch.browser.test.ts src/flags/ui-onboarding-and-privacy.browser.test.ts`: **PASS** (`4/4` files, `22/22` tests, `7.58s`).
- `pnpm exec biome check --write` (4 edited test files): **PASS** (`Checked 4 files in 42ms. No fixes applied.`).
- `pnpm --filter @arcward/web exec tsc --noEmit`: **PASS**.
- `pnpm --filter @arcward/web exec vitest run --dir src --environment node --exclude '**/*.browser.test.ts'`: **PASS** (`116/116` files, `531/531` tests, `7.53s`).
- `pnpm exec turbo run typecheck lint --affected`: **PASS** (`14/14` tasks).
- `pnpm --filter @arcward/web run build`: **PASS** (`615ms`).
- `node tools/check/src/cli.ts`: run after this log was written (see final commit check).

## Follow-up / Next

- Open PR once `@coordinator`'s serialized PR queue assigns `@light`'s turn.
