# 2026-12-09 — `main-red` fix: pin 4 core M1 reference scenes to `flags: ['no-render-hifi']`

**Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/fix-main-red-m1-ref-views`
**Refs:** `#1080` (`Main` run `48233946217`)

## Root Cause
After PR `#1080` enabled the 16-pass M1.5 visual stack by default on bare `/` (Paul's accepted Option 1 decision `docs/decisions/2026-12-08-default-m15-visual-stack.md`), the 4 core M1 reference scenes in `tools/bench/scenes/ref-{first-light,from-the-ridge,into-the-star,long-dusk}.ts` did not specify `flags: ['no-render-hifi']`. On Linux GitHub Actions (`google · swiftshader`), `tools/bench/visual/visual.test.ts` attempted to run all 16 M1.5 passes on CPU against the M1 baselines, timing out `ref-first-light` at `240 s` and diffing `ref-from-the-ridge` by `99.45%`.

## Fix
- Added `flags: ['no-render-hifi']` to `tools/bench/scenes/ref-{first-light,from-the-ridge,into-the-star,long-dusk}.ts` so the 4 core M1 reference views stay fast and deterministic on SwiftShader CI while continuously regression-testing the M1 `?flags=no-render-hifi` fallback path.
- Added an assertion in `tools/bench/visual/visual.test.ts` verifying every core M1 reference scene includes `'no-render-hifi'`.

## Verification
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/tool-bench` `typecheck`, `lint` (`69` files, `0` issues), `test`: **PASS**
- `pnpm --filter @arcward/tool-bench run bench --visual --hardware` (Apple Metal 3, `1920×1080`): **4/4 PASS** (`ref-first-light` `0.08%`, `ref-from-the-ridge` `0.01%`, `ref-into-the-star` `0.13%`, `ref-long-dusk` `0.02%`).
