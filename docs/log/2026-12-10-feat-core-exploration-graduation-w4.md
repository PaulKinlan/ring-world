# 2026-12-10 — Flag Graduation Wave 4: Core Exploration, Comfort HUD & Atmosphere Defaults

- **Author:** `[antigravity gemini-4-neon-high]` (`player-controller`)
- **Branch:** `antigravity/feat-core-exploration-graduation-w4`
- **Decision:** `docs/decisions/2026-12-09-graduate-flags-to-core-with-options.md`

## Summary

Graduates 5 mature, cold-boot-safe, `apply()`-only exploration, comfort HUD, class-switching, photo studio, and audio-director flags to default-on core via `FeatureFlag.defaultEnabled: true`, while skipping flags that mount visible fixed bare-`/` triggers or buttons (`controls-guide`, `quick-jump`, `scale-guide`, `next-overlook`, `sound-mixer`, `perf-profiler` with `defaultOpen: true`) or have explicit off-by-default test locks (`a11y-settings`, `first-light`), preserving zero layout/mobile `844x390` thumb-zone overlap on bare `/`:

- `apps/web/src/flags/audio-director.ts` (`audio-director`, `defaultEnabled: true`, lazy `import('../audio-director/boot.ts')`, gesture-gated shared `AudioDirector` + generative ambient music & WCAG captions, `Alt+Shift+D`, zero DOM)
- `apps/web/src/flags/contextual-hud.ts` (`contextual-hud`, `defaultEnabled: true`, lazy `import('../contextual-hud/boot.ts')`, auto-declutters dormant telemetry panels with `peekPill.hidden = true` until `Alt+Shift+K`)
- `apps/web/src/flags/instant-class-switch.ts` (`instant-class-switch`, `defaultEnabled: true`, lazy `import('../instant-class-switch/swap.ts')` on first class switch, `1–9` / Keep view hot-swap, zero DOM on boot)
- `apps/web/src/flags/photo-mode.ts` (`photo-mode`, `defaultEnabled: true`, lazy `import('../photo-mode/boot.ts')`, `overlay.hidden = true` / `drawer.hidden = true` until `Shift+P`)
- `apps/web/src/flags/sky-arch-beacons.ts` (`sky-arch-beacons`, `defaultEnabled: true`, lazy `import('../presence/boot.ts')`, local `'stealth'` privacy default, `KeyU` toggle, zero DOM / zero network on boot)
- `apps/web/src/flags/core-graduation-w4.test.ts`: deterministic unit regression tests asserting `defaultEnabled === true`, `configure === undefined`, `typeof apply === 'function'`, lazy dynamic `import()` with zero eager heavy-package value imports, `SKELETON_DEFAULT_FLAGS` exclusion, bare-boot `flagsOn([], allFlags())` activation, and independent `no-<name>` / `-<name>` opt-outs.
- `README.md`: regenerated via `pnpm --filter @arcward/web run flags:doc` (`248 flags, 41 on by default`).

## Verification

### Off-GPU Pre-Flight
- `pnpm --filter @arcward/web typecheck` (`tsconfig.json` + `tsconfig.node.json`): **PASS**
- `pnpm --filter @arcward/web lint` (`biome check .`): **`946` files clean, `0` fixes**
- `pnpm --filter @arcward/web exec vitest run --project node src/flags/core-graduation-w4.test.ts --repeats 10`: **`2/2` passed (`9 ms`)**
- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/bundle-diet.test.ts src/skeleton/flags-doc.test.ts`: **`2/2` files (`7/7` tests) passed**
- `pnpm check --browser=none`: **PASS in `20 s`** (`17/17` repo checks in `3.0 s`; `@arcward/web` `lint`, `typecheck`, `build` `2277` modules, `test:node` **`262/262` files / `1495/1495` tests** in `14.60 s`)
- Hygiene & `#8544` IP audit: `0` external IP terms, `0` `packages/core` / `packages/render` / `packages/ui` / `pnpm-lock.yaml` edits.

### Full `pnpm check` (GPU-Verified on Latest `origin/main` `18ceb6e33`)
- Merged latest `origin/main` (`18ceb6e33`) into `antigravity/feat-core-exploration-graduation-w4` -> merge commit `635dd6e36` (`0` `.ts` / `README.md` edits beyond Part-1 PASS `2d9c756ce`).
- Ran `pnpm install --frozen-lockfile --prefer-offline && pnpm check` (uncached):
  - **`pnpm check passed on 635dd6e36 in 45 s`**
  - `repo checks`: **`17/17` passed in `3.2 s`**
  - `typecheck, lint, Node tests, and build (affected)`: **passed in `10.3 s`** (`@arcward/web:lint` `946` files `0` fixes, `tsc --noEmit`, `@arcward/web:build` `2280` modules transformed, `@arcward/web:test:node` **`262 passed (262)` files / `1498 passed (1498)` tests**)
  - `browser tests (@arcward/web)`: **passed in `29.5 s`** (`chromium-isolated` **`91 passed (91)` files / `240 passed (240)` tests** incl. `mobile/integration`, `bare-launchers`, `skeleton-defaults`, `instant-class-switch`, `a11y`; `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` files / `72 passed | 2 skipped (74)` tests**, pre-existing `skeleton-shared.browser.test.ts` copy-fallback skip).
