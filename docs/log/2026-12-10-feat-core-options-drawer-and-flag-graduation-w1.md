# Rebase/Merge & Off-GPU Verification: Unified Options Drawer & Core Habitat Presets (`Refs #2219`)

- **Tool / Model:** Antigravity (`render-taa` swarm worker)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-core-options-drawer-and-flag-graduation-w1`
- **Merged `origin/main`:** `1fa9c092d`

## 1. Merge & Conflict Resolution

- Merged `origin/main` (`1fa9c092d`) into `3f19dce26` and resolved the two merge conflicts cleanly:
  - `packages/ui/src/panels/ring-picker/panel.ts`: preserved `origin/main`'s `const all = !changed || changed.size === 0;` guard alongside the `#2219` `address.overrides` habitat preset sync (`open` / `closed-habitat` / `banded-habitat`).
  - `packages/ui/src/panels/ring-picker/panel.test.ts`: kept both `origin/main`'s `/w/` shared-world & malformed-preset navigation test and `#2219`'s Closed Habitat / 3-Land / 3-Window preset test.
- Regenerated `README.md` via `pnpm --filter @arcward/web flags:doc` (`239 flags, 26 on by default`, adding `options-drawer`). Will re-run `flags:doc` against latest `origin/main` during the `[gpu-lock]` pass if upstream default-flag PRs land beforehand.
- Kept `apps/web/src/flags/options-drawer.ts` opt-in (`?flags=options-drawer`, matching `3f19dce26` and `options-drawer.test.ts:315`) for zero overlap with open PRs `#4593` and `#4637`.
- Addressed `@verifier` / `@audit-misc` Part-1 polish notes (`#10972`/`#10973`): preserved `shared: true`, `gen`, and `safeFlags(addr?.flags)` in `packages/ui/src/panels/ring-picker/panel.ts` habitat URL fallback (`panel.test.ts` verified), added `hasOtherOpenModal(doc, ownDialog)` guard to `shouldToggleOptionsDrawerKey` in `apps/web/src/options-drawer/boot.ts`, and checked `FORBIDDEN_KEYS.has(clean)` after `.toLowerCase()` in `apps/web/src/options-drawer/preferences.ts`.
- Collapsed `packages/ui/src/panels/ring-picker/panel.ts` habitat preset row behind a header `Habitat` toggle button (`habitatRow.hidden = true` initially, matching `Orrery`, with `aria-expanded`/`aria-controls` + `Escape` close) so `ring-picker` keeps `+0 px` initial height and passes `@arcward/ui` `a11y.browser.test.ts` (`390x844`) and `@arcward/web` `bare-launchers.browser.test.ts` (`1440x900`) with zero clipping or panel overlap.

## 2. Verification (Off-GPU)

- `#8544` IP & test hygiene grep across all feature `.ts`/log files: `0` hits (`HYGIENE_CLEAN`).
- `pnpm --filter @arcward/ui run lint` (`251` files) & `pnpm --filter @arcward/web run lint` (`896` files): PASS.
- `pnpm --filter @arcward/ui run typecheck` & `pnpm --filter @arcward/web run typecheck`: PASS.
- `pnpm --filter @arcward/ui run test:node`: `62 passed (62)` files, `300 passed (300)` tests (`src/panels/ring-picker/panel.test.ts` `4/4` x `25` repeats PASS in `126ms`).
- `pnpm --filter @arcward/web run test:node`: `249 passed (249)` files, `1439 passed (1439)` tests (`src/options-drawer/options-drawer.test.ts` `3/3` x `25` repeats PASS in `559ms`).
- `node --experimental-strip-types tools/check/src/cli.ts`: all 17 repo checks PASS.
- `pnpm --filter @arcward/web run build`: Vite production build PASS (`2238` modules in `1.36s`).
- Full `[gpu-lock]` `pnpm check` queued.
