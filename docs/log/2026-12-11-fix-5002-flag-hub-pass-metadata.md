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
- `[chromium-slot]` full `pnpm check`: queued cleanly behind `PR #5003` (`#4978`).
