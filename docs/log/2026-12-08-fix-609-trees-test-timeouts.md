# Fix `#609`: raise SwiftShader CI timeouts in `trees/pass.browser.test.ts`

- **Tool:** Antigravity (swarm worker `render-taa`)
- **Date:** 2026-12-08
- **Issue:** Closes `#609`
- **Branch:** `antigravity/fix-609-trees-test-timeouts`

## Cause

`packages/render/src/trees/pass.browser.test.ts` hardcoded `30_000 ms` timeouts on lines 204, 343, 383, and 458 (half of Vitest's `60_000 ms` browser default) and `45_000 ms` on line 288. Under concurrent Linux SwiftShader CI (`PR #592` `48131991405`, `PR #362` `48130190824` attempt 2, `PR #530` `48131994872`), multi-capture tests (`responds to shadow-plate dimming (sunDir.w) and vertex wind sway (attrs.y)`) exceeded `30_000 ms` (`30483 ms` observed on `PR #592`), while `streams tiles and meshes...` already ran `31840 ms` vs `45_000 ms`.

## Changes

- `packages/render/src/trees/pass.browser.test.ts`:
  - Raised shader compile smoke timeout (`:204`) `30_000 -> 60_000`.
  - Raised multi-capture / streaming / device-loss test (`:288`) `45_000 -> 120_000`.
  - Raised shadow/wind (`:343`), great-ring wrap (`:383`), and world-locked wind (`:458`) timeouts `30_000 -> 90_000`.
  - All pixel, shadow, wind, seam, and floating-origin assertions remain unchanged.
- `docs/log/2026-12-08-fix-609-trees-test-timeouts.md`: this session log.

## Verification

- `pnpm --filter @arcward/render exec biome check src/trees/pass.browser.test.ts`: passed (`1` file, `0` errors).
- `pnpm --filter @arcward/render typecheck`: passed.
- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render exec vitest run --project node src/trees/`: `4/4` files, `20/20` tests passed in `460 ms`.
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/trees/pass.browser.test.ts`: **1/1 file, 6/6 tests passed in `199 ms` (`1.19 s` total, warm encode CPU `max = 0.100 ms`)** on Apple Metal 3.
