# 2026-12-10 — Eliminate `passes.ts` Eager Glob Fan-Out in `@arcward/render` Tests

- **Tool / Model:** Antigravity (`gemini-4-neon`, worker `@waterfalls`)
- **Branch:** `antigravity/perf-render-test-passes-glob`
- **Goal:** Eliminate the ~35,903 redundant pass + WGSL shader module loads caused by per-pass tests and `Renderer` statically importing `packages/render/src/frame/passes.ts` (`import.meta.glob('../*/pass.ts', { eager: true })`), while keeping `discoverPasses()` 100% backwards-compatible and strengthening exhaustive discovery coverage in `packages/render/src/frame/passes.test.ts`.

## What Changed

1. **Zero-glob filter split (`packages/render/src/frame/pass-filter.ts` + `packages/render/src/frame/passes.ts`):**
   - Extracted `PassModule`, `PassEntry`, `CLOSED_CYLINDER_AUTO_FLAGS`, `isClosedCylinderRing()`, and `enabledPasses(entries, flags, ring)` into `packages/render/src/frame/pass-filter.ts` (zero `import.meta.glob`, zero pass imports).
   - `packages/render/src/frame/passes.ts` re-exports all five from `./pass-filter.ts` and preserves the synchronous `discoverPasses()` export unchanged for `@arcward/render` public consumers (`packages/render/src/index.ts`, `apps/web` tests, and `packages/render/src/frame/passes.test.ts`).
2. **Lazy pass discovery in `Renderer` (`packages/render/src/frame/renderer.ts`):**
   - Switched `renderer.ts` from a static value import of `./passes.ts` to `./pass-filter.ts` (and updated `packages/render/src/frame/renderer.test.ts` to import `CLOSED_CYLINDER_AUTO_FLAGS` / `PassEntry` from `./pass-filter.ts`).
   - When callers supply `opts.passes` (over 170 isolated browser/unit tests and workbenches), `./passes.ts` is never imported at all.
   - When `opts.passes` is omitted (production Render Worker and worker integration tests), `#setup()` dynamically imports `./passes.ts` in parallel with `createGpu()` (with safe fallback in `#initPasses()`), populating `#allEntries` so ring-change reconciliation (`#reconcilePassesForRing`) and closed-cylinder auto-activation (`#4589`) behave identically.
3. **Exhaustive single-load discovery test (`packages/render/src/frame/passes.test.ts`):**
   - Added an exhaustive check comparing every `packages/render/src/*/pass.ts` directory on disk (`node:fs` `readdirSync`) against `discoverPasses()`: verifies exact sorted set equality across all 161 pass modules, zero duplicates, function `default` exports, valid non-empty string `flag` gating, and `supersededBy` suppression in one single load.
4. **Decoupled 222 per-pass & frame render test files (`packages/render/src/**/*.test.ts` & `*.browser.test.ts`):**
   - Switched 215 single-pass, 6 multi-pass (`renderer.browser.test.ts`, `atmosphere/pass.browser.test.ts`, `atmosphere-hifi/pass.browser.test.ts`, `shadows/pass.browser.test.ts`, `terrain/surfaces-wiring.browser.test.ts`, `shader-debug/pass.browser.test.ts` covering all 4 `shader-debug*` modes), and `frame/renderer.test.ts` from `../frame/passes.ts` to `../frame/pass-filter.ts` + direct local pass module imports.
   - Zero assertions were removed or weakened; every pass test continues asserting its own `flag`, `default` factory, `order`, and `enabledPasses()` gating.
   - Scoped `packages/render/src/craft/wiring.test.ts` with `vi.mock('../frame/passes.ts', ...)` returning `craft/pass.ts` so the `startRenderWorker` test (`flags: [CRAFT_FLAG]`) no longer transforms 161 unrelated passes (`8.5 s–30 s` -> `267 ms`, 0% timeout flake).

## Measurements (Mac, Apple Metal 3 WebGPU)

| Suite | BEFORE (`origin/main`) | AFTER | Speedup |
| --- | ---: | ---: | ---: |
| `@arcward/render` Node (`285` files, `1,981` tests) | `74.89 s` (`import 54%, transform 24%, tests 21%`, `141.3 s` CPU) | **`9.23 s`** uncontended (`tests 75%, import 17%, transform 7%`, `71.1 s` CPU) | **`8.11×` faster (`-87.7%`, `-65.7 s`)** |
| `@arcward/render` Browser (`177` files, `523` tests, Apple Metal 3) | `250.12 s` (`237.5 s` Vitest, `import 57%` = `135.4 s`) | **`41.89 s`** (`43.17 s` wall, `tests 45%, import 37%, worker 18%`) | **`5.79×` faster (`-82.7%`, `-207.0 s`)** |
| **Combined `@arcward/render` (Node + Browser)** | **`325.01 s` (`5m 25s`)** | **`52.40 s`** | **`6.20×` faster (`-4m 33s`)** |
| 10-file Browser Spot Benchmark (`chromium-isolated`) | `9.78 s` (`import 77%`, `16.75 s` CPU) | `import 25%`, `6.73 s` CPU | **`2.49×` less CPU** |

## Verification

- `./node_modules/.bin/biome check packages/render/src/`: `1,065` files, `0` issues.
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: `0` errors.
- `node tools/check/src/cli.ts`: `17/17` repo checks passed.
- `./node_modules/.bin/vite build apps/web`: built cleanly (`2,209` modules, `2.53 s`).
- Local `pnpm check` run on final commit (with latest `origin/main` merged in) recorded on the pull request.
