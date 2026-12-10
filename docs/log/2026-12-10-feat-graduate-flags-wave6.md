# 2026-12-10 — Flag Graduation Wave 6: Controls Guide, World Atlas, Shared-World Edits, Sound Mixer & World Lab

- **Author:** `[antigravity gemini-4-neon-high]` (`worldgen-terrain`)
- **Branch:** `antigravity/feat-graduate-flags-wave6`
- **Decision:** `docs/decisions/2026-12-09-graduate-flags-to-core-with-options.md`

## Summary

Graduates 5 mature, cold-boot-diet-safe, `apply()`-only exploration, controls, audio, shared-world, and atlas flags to default-on core via `FeatureFlag.defaultEnabled: true` (`46 -> 51` core flags on by default):

- `apps/web/src/flags/controls-guide.ts` (`controls-guide`, `defaultEnabled: true`, lazy `import('../controls-guide/boot.ts')`, `?` / `Shift+/` Adaptive Quick-Reference Controls Guide reacting to Keyboard, Touch, Gamepad & A11y presets; top-bar trigger clears mobile thumb zones, dialog starts closed, zero network on `/r/`)
- `apps/web/src/flags/ring-atlas.ts` (`ring-atlas`, `defaultEnabled: true`, lazy `import('../ring-atlas/boot.ts')`, `Alt+Shift+Z` World Atlas Featured Worlds launcher & bookmarks; top-center pill clears mobile thumb zones, zero network on `/r/`)
- `apps/web/src/flags/shared-edits.ts` (`shared-edits`, `defaultEnabled: true`, lazy `import('../shared-edits/boot.ts')`, `Alt+Shift+X` Phase-3 shared-world digging/building sync & rollback; completes the `/w/` shared-world trio alongside Wave 5's `shared-world-sync` & `live-presence`, strictly hidden with zero network on `/r/`)
- `apps/web/src/flags/sound-mixer.ts` (`sound-mixer`, `defaultEnabled: true`, lazy `import('../sound-mixer/boot.ts')`, `Alt+Shift+4` live soundscape & acoustic mixer; bottom-center pill clears mobile thumb zones, panel starts hidden, zero network on `/r/`)
- `apps/web/src/flags/world-lab.ts` (`world-lab`, `defaultEnabled: true`, lazy `import('../world-lab/boot.ts')`, `Alt+Shift+W` World Lab geometry & generator switcher driving the `@arcward/ui` `world-lab` panel; auto-folds into mobile `.aw-sheet`, zero body appends, zero network on `/r/`)
- `apps/web/src/flags/core-graduation-w6.test.ts`: deterministic Node unit tests verifying `defaultEnabled === true`, `configure === undefined`, `typeof apply === 'function'`, lazy `import()` with zero eager heavy-package imports, `SKELETON_DEFAULT_FLAGS` exclusion, `ui-tool-dock` left `defaultEnabled: undefined` (preserving `skeleton/wire.ts` bare-`/` `lazyLaunchers` wiring), bare-boot activation, independent `no-<name>` / `-<name>` opt-outs, and zero network fetches / clean teardown on `/r/`.
- `README.md`: regenerated via `pnpm --filter @arcward/web run flags:doc` (`250 flags, 51 on by default`).

*(Note on candidate selection: `field-guide` and `expedition-journal` were already `defaultEnabled: true` from Wave 2 (`65836512a`); `fast-travel` mounts a visible fixed bare-`/` corner pill; `ui-tool-dock` is already wired on bare `/` by `skeleton/wire.ts` with `lazyLaunchers` and must stay `defaultEnabled: undefined`; `ring-codex` and `ambient-mixer` currently open visible panels at boot (`data-open="true"`). Swapping cleanly to `controls-guide`, `shared-edits`, and `world-lab` keeps bare `/` thumb zones and `lazyLaunchers` wiring intact.)*

## Verification

- **Off-GPU checks (passed):**
  - `pnpm --filter @arcward/web run flags:doc`: regenerated `README.md` (`51 on by default`).
  - `pnpm --filter @arcward/web exec biome check`: `6` edited/added files clean (`0` warnings, `0` fixes); full `@arcward/web:lint` (`956` files) clean.
  - `pnpm --filter @arcward/web typecheck` (`tsconfig.json` + `tsconfig.node.json`): clean (`0` errors).
  - `core-graduation-w6.test.ts --repeats 10`: **`1/1` file, `3/3` tests x11 passed (`10 ms`)**.
  - `bundle-diet.test.ts`, `flags-doc.test.ts`, `controls-guide.test.ts`, `ring-atlas.test.ts`, `shared-edits.test.ts`, `sound-mixer.test.ts`: **`6/6` files, `46/46` tests passed (`1.22 s`)**.
  - `pnpm check --browser=none`: **passed in `10 s`** (`17/17` repo checks `2.4 s`, `@arcward/web:lint` `956` files, `@arcward/web:typecheck`, `@arcward/web:build`, `@arcward/web:test:node` **`266/266` files / `1513/1513` tests**).
- **Full GPU `pnpm check`:** pending `[gpu-lock]` (will verify `mobile/integration.browser.test.ts`, `bare-launchers.browser.test.ts`, `skeleton-defaults.browser.test.ts`, and all `@arcward/web` browser suites).
