# 2026-12-08 — `test-1039-render-part2` (`packages/render` `performance.now()` & `measureBudget` cleanup)

**Agent:** `[antigravity gemini-4-neon-xhigh]`
**Refs:** `#1039` (remaining `packages/render` part 2 slice, 100% disjoint from open `#1058`/`#1064`/`#1065`/`#1066`)

## Scope (`20` test files + this log)
- **Migrated 3 remaining uncalibrated CPU timing assertions onto `@arcward/perfkit`'s `measureBudget`:**
  - `packages/render/src/atmosphere-hifi/pass.browser.test.ts`: 3-pass CPU encode check (`0.615 ms`, `raw=0.615 ms`, `factor=1.00x`, real budget `3 ms`, `10x = 30 ms`).
  - `packages/render/src/frame/renderer.browser.test.ts`: 30-frame/round render CPU check (`0.020 ms/frame`, `raw=0.020 ms`, `factor=1.00x`, real budget `1 ms`, `10x = 10 ms`).
  - `packages/render/src/terrain/pass.browser.test.ts`: 3-frame/round × 3-round terrain render CPU check (`0.217 ms/frame`, `raw=0.217 ms`, `factor=1.00x`, real budget `2 ms`, `10x = 20 ms`, `120 s` SwiftShader timeout headroom — reduced from `5 * 10 = 50` frames after CI run `48231550083` timed out at `90 s` on Linux SwiftShader).
- **Replaced `performance.now()` polling / deadline / backoff helpers with `Date.now()` across all 12 in-scope subdirectories** (`ambient`, `atmosphere`, `atmosphere-hifi`, `debug`, `device`, `digging`, `frame`, `groundcover`, `resolve`, `shader-debug`, `sky`, `terrain`):
  - `ambient/wiring.browser.test.ts`, `atmosphere/pass.browser.test.ts`, `atmosphere-hifi/pass.browser.test.ts`, `debug/pass.browser.test.ts`, `device/vram.browser.test.ts`, `digging/pass.browser.test.ts`, `frame/{hifi,renderer,worker-light,worker}.browser.test.ts`, `groundcover/pass.browser.test.ts`, `resolve/{pass,rebase}.browser.test.ts`, `shader-debug/pass.browser.test.ts`, `sky/pass.browser.test.ts`, `terrain/{pass,queue,surfaces-wiring,water-glint}.browser.test.ts`, and `terrain/stream.test.ts` (L453 backoff `futureMs` only — disjoint from `#1071` L475+).
- **Explicitly untouched:** `clouds/`, `water/`, `shadows/`, `micro-life/` (held by open `#1064`/`#1065`/`#1066`/`#1058`), plus `trees/`, `waterfalls/`, `world-markings/`, `packages/core/**`, and `pnpm-lock.yaml`.

## Verification
- `grep -rn "performance\.now"` across all 12 in-scope `packages/render/src/*` directories (`*.test.ts`): **`0` hits**.
- `pnpm biome check packages/render/src/`: **PASS** (`327` files, `0` errors, `0` warnings).
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render typecheck`: **PASS**.
- `pnpm --filter @arcward/render exec vitest run --project node`: **`96/96` files (`610/610` tests) PASS** (`20.66 s`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated` (all `19` edited `*.browser.test.ts` files): **`19/19` files (`96/96` tests) PASS** (`19.39 s`); re-verified `frame/renderer.browser.test.ts` + `terrain/pass.browser.test.ts` after `measureBudget` migration (**`2/2` files, `26/26` tests PASS**, `7.02 s`).
- `pnpm --filter @arcward/web build`: **PASS** (`465` modules, `424 ms`).
