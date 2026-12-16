# 2026-12-16: Eliminate All 5 Legacy `PASS_ORDER.clouds` Offset Collisions (#6814)

## Summary
Eliminated all 5 remaining `PASS_ORDER.clouds + N` render-pass sort-key collisions under #6814 (`Refs #5374`) so every pass in `packages/render/src/` has a unique deterministic pass order and `LEGACY_CLOUD_OFFSET_COLLISIONS` is ratcheted to `{}` (`0` allowlisted collisions).

## Pass Order Reassignments
| Feature | Previous Offset (`Order`) | Collided With | New Offset (`Order`) | Files Updated |
| --- | --- | --- | --- | --- |
| `weather-terminator` | `+15` (`325`) | `ecology` | `+16` (`326`) | `packages/render/src/weather-terminator/{pass.ts,workbench.test.ts}` |
| `transit-ride` | `+18` (`328`) | `signal-cairns` | `+13` (`323`) | `packages/render/src/transit-ride/{types.ts,transit-ride.test.ts}` |
| `weather` | `+20` (`330`) | `craft` | `+21` (`331`) | `packages/render/src/weather/types.ts` |
| `sky-trails` | `+38` (`348`) | `chord-arc` | `+43` (`353`) | `packages/render/src/sky-trails/{trails.ts,trails.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` |
| `warp-streaks` | `+48` (`358`) | `diamond-dust` | `+49` (`359`) | `packages/render/src/warp-streaks/{model.ts,warp-streaks.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` |

- Emptied `LEGACY_CLOUD_OFFSET_COLLISIONS = {}` in `tools/check/src/pr-quality-guards.ts` and added an explicit zero-entry regression test in `tools/check/src/pr-quality-guards.test.ts`.
- Relative visual layering between `PASS_ORDER.clouds` (`310`) and `PASS_ORDER.resolve` (`800`) is preserved (`transit-ride` `323 < craft 330`, `weather-terminator 326 < weather 331`, `sky-trails 353 < starwell-beams 356`, `warp-streaks 359 > 356`).

## Verification
- Stage-1 off-GPU checks (`0` Chromium): `@arcward/tool-check` Vitest suite, `node tools/check/src/cli.ts`, `@arcward/render` affected Node Vitest suites, Biome lint, and `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` run against branch `HEAD`.
