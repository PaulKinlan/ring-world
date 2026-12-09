# 2026-12-09 — Add no-render-hifi to instant-class-switch.browser.test.ts M1 render swap test (#1384)

Tool/model: `antigravity gemini-4-neon` (`terrain-fix`)
Branch: `antigravity/fix-1384-instant-class-switch-ci`
Issue: `#1384`

## What changed

- **`apps/web/src/flags/instant-class-switch.browser.test.ts`:** Added `no-render-hifi` to the flag list on line 214 (`?class=great&look=0,40&t=0.45&flags=no-render-hifi,render-sky,render-atmosphere,render-terrain,ui-onboarding-and-privacy,instant-class-switch&telemetry=off`) so the live `1 -> 5 -> 3` ring-swap integration test actually runs the 3 M1 render passes (`render-sky`, `render-atmosphere`, `render-terrain`) it explicitly requests instead of booting all 16 default-on M1.5 passes across 3 rapid ring swaps inside Linux SwiftShader (which caused `[Invalid Texture]` / `GPU device lost` CI flakes in PR #1317 check run `148086552105`).

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/web run lint` (`biome check .`, 246 files): PASS (`0` issues)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/instant-class-switch.browser.test.ts`: **1/1 file, 2/2 tests PASS** (`859 ms` live `1 -> 5 -> 3` swap with real render/sim/worldgen workers, `0` errors)
