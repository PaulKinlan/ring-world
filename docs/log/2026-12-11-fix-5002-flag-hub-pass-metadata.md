# 2026-12-11: Fix Flag Hub `catalog.test.ts` timeout & remove `@arcward/render` import (#5002, Refs #4765)

Agent: Antigravity (`gemini-pro`)
Issue: [#5002](https://github.com/PaulKinlan/ring-world/issues/5002) (`Closes #5002`, `Refs #4765`)

## Root cause

`apps/web/src/flag-hub/boot.ts` previously ran `void import('@arcward/render')` purely to append render pass flags from `PASS_METADATA`. While Rolldown tree-shook `PASS_METADATA` down to a `6,284 B` (`1,899 B` gz) dynamic chunk in `vite build`, Vitest's Node SSR loader executes `packages/render/src/index.ts` without tree-shaking — pulling all 162 `packages/render/src/*/pass.ts` modules on every Flag Hub test worker (`47.1 s` in `flag-hub.test.ts`, and `20.1 s` timeout flake in `flag-hub/catalog.test.ts:128`). Adding a package subpath export (`@arcward/render/pass-metadata`) is disallowed by `tools/check/src/layers.ts:44` and `tools/check/src/imports.ts:226`.

## What was done

- Added `apps/web/src/flag-hub/render-pass-flags.ts` (`RENDER_PASS_FLAGS`: 162 sorted `[id, flag]` pairs mirroring `PASS_METADATA` with zero `@arcward/render` imports, matching the `oneill-cylinder/ui-bridge.ts` parity pattern).
- Updated `apps/web/src/flag-hub/boot.ts` to populate render pass flags synchronously from `RENDER_PASS_FLAGS` instead of `void import('@arcward/render')`.
- Added strict 1:1 parity test in `apps/web/src/skeleton/wire.test.ts` comparing `RENDER_PASS_FLAGS` directly against `@arcward/render`'s `PASS_METADATA`.

## Measurements

- **Flag Hub chunk (`vite build`):** eliminated the dynamic `import('./src-CPGHkobJ.js')` (`6,284 B` raw / `1,899 B` gz) `@arcward/render` chunk from Flag Hub (`38,757 B` + `6,284 B` = `45,041 B` / `14,488 B` gz -> `boot-BAE4AbXw.js` **`43,617 B` / `13,780 B` gz**, `-1,424 B` raw / `-708 B` gz, zero dynamic `@arcward/render` chunk requests, synchronous load).
- **Vitest `--repeats 5` (after final edit):**
  - `src/flag-hub/catalog.test.ts`: `20.1 s` parallel flake (`772 ms` standalone) -> **`58 ms` (`×5`)**
  - `src/flags/flag-hub.test.ts`: `47.1 s` parallel (`1,025 ms` standalone) -> **`367 ms` (`×5`)**
  - `src/flag-hub/boot.test.ts`: **`61 ms` (`×5`)**
  - `src/skeleton/wire.test.ts`: **`26 ms` (`×5`)** (`1:1` live parity with `@arcward/render` `PASS_METADATA` verified)
- **Full uncached `pnpm check --browser=none` (`ea3dd4341`, `0` cached):**
  - `19/19` repo checks (`2.7 s`), `@arcward/web:lint` (`1108` files, `601 ms`), `@arcward/web:typecheck`, `@arcward/web:build` (`2465` modules), `@arcward/web:test:node` **`304/304` files / `1754/1754` tests in `7.37 s`** (down from `58.52 s` — **`flag-hub.test.ts` `47.1 s -> 85 ms`**, **`catalog.test.ts` `20.1 s` timeout -> `11 ms`**, `boot.test.ts` `12 ms`, `wire.test.ts` `5 ms`), total **`13 s`**.
- **Chromium `flag-hub-v2.browser.test.ts --repeats 3` (`fb5335e4f`):** `1/1` file / `1/1` test × 3 PASS (`343 ms`, `1.73 s` total).
- **Full uncached `pnpm check` (`d714db341`, merged through `origin/main` `6085feebd`, `0` cached):**
  - `19/19` repo checks (`6.4 s`), `@arcward/web` `typecheck` / `build` (`2468` modules) / `lint`, `@arcward/web:test:node` **`306/306` files / `1771/1771` tests in `9.53 s`** (`flag-hub.test.ts` `103 ms`, `catalog.test.ts` `16 ms`).
  - `@arcward/web:test:browser` (`69.3 s`): `chromium-isolated` **`104/104` files / `296/296` tests in `44.44 s`** (`flag-hub-v2.browser.test.ts` `188 ms`), `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` files / `72 passed | 2 skipped (74)` tests in `22.63 s`** (pre-existing `skeleton-shared.browser.test.ts` skip).
  - Total: **`pnpm check passed on d714db341 in 88 s`**.
- Note: also diagnosed & commented on open issue `#4838` (`mobile/integration.browser.test.ts:456` cold-vs-warm `caves-hud` race seen once on `vitest.copy.config.ts` during an unrelated earlier run on `fb5335e4f`).
