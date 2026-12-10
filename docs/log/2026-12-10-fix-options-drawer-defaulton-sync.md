# 2026-12-10 — Options Drawer `defaultOn` sync with graduated core flags + anti-drift test

- **Agent:** `[antigravity opus-5.5-high]` (`render-terrain`; switched from `gemini-4-neon-high` at 18% quota)
- **Branch:** `antigravity/fix-options-drawer-defaulton-sync`
- **Scope:** `apps/web/src/options-drawer/{preferences.ts,options-drawer.test.ts}` and this log. No edits to `README.md`, `apps/web/src/flags/*`, `packages/*`, or `pnpm-lock.yaml`.

## Problem

`OPTION_TOGGLE_CATALOG` in `preferences.ts` declares a `defaultOn` per toggle. Flag Graduation Waves 4–6 set `defaultEnabled: true` on more flag files, but five catalog entries still said `defaultOn: false`:

| Flag | Flag file `defaultEnabled` | Catalog `defaultOn` before | After |
| --- | --- | --- | --- |
| `world-lab` | `true` (Wave 6) | `false` | `true` |
| `sky-arch-beacons` | `true` | `false` | `true` |
| `photo-mode` | `true` | `false` | `true` |
| `audio-director` | `true` | `false` | `true` |
| `sound-mixer` | `true` (Wave 6) | `false` | `true` |

What this broke:
- `buildOptionsReloadFlagList` adds a `no-<flag>` opt-out only for disabled entries whose `defaultOn` is `true`. When a player turned one of these five off and the drawer then reloaded (because some other reload-mode toggle changed), the URL had no `no-<flag>`, so the flag came back on.
- `resolveEffectiveOptionEnabled` falls back to `defaultOn` once a flag is no longer in `app.flags`, so the toggle could show the wrong state.

## Audit (all 51 catalog entries)

Every entry was compared against what a bare page actually boots. A flag is on by default when any of these is true:
1. its flag file sets `defaultEnabled: true` (`allFlags()`);
2. the skeleton boots it via `SKELETON_DEFAULT_FLAGS` (the M1.5 hi-fi stack: `render-hifi`, plus `render-shadows`, which has no flag file);
3. the drawer itself hydrates it via `GRADUATED_CORE_FLAGS` (Wave 1–3; `ui-survey-callouts` and `a11y-settings` have no `defaultEnabled` in their flag files but are booted by `resolveWave1BootFlags`).

After the fix, all 51 entries match. The other 46 entries, including the three `#173` travel mechanics (`coriolis-hops`, `rim-ascender`, `hydro-skimmer`), which are correctly off, already matched.

**Deviation from the brief:** the brief suggested `expect(item.defaultOn).toBe(Boolean(flag.defaultEnabled))`. As written, that check would fail on four entries that are correctly `true`: `render-hifi`, `render-shadows`, `ui-survey-callouts` and `a11y-settings`. The test therefore compares against the union of the three sources above. It also asserts the one-way rule from the brief directly: a flag file with `defaultEnabled: true` must have `defaultOn: true`.

## Test added (`options-drawer.test.ts`)

`keeps every catalog defaultOn in exact parity with the real core default (anti-drift across Flag Graduation Waves)`:
- Checks that each entry's `defaultOn` equals the core default from the three sources above, and collects any mismatches into a list.
- Checks the one-way rule: `defaultEnabled: true` implies `defaultOn: true`.
- Checks that every entry is either a registered flag file or a skeleton default.
- Pins the five previously drifted flags.
- Checks that disabling `sound-mixer` and `photo-mode` now produces `['no-photo-mode', 'no-sound-mixer']` from `buildOptionsReloadFlagList`.
- **Sanity check:** with the `preferences.ts` fix stashed, the new test fails (`world-lab: expected false to be true`); with the fix applied, it passes.

## Checks

- `biome check apps/web/src/options-drawer/`: clean (1 formatting fix applied).
- `@arcward/web typecheck`: pass.
- `vitest run --project node --repeats 10 src/options-drawer/options-drawer.test.ts`: `1/1` file, `7/7` tests pass. Rule-9 `filter+count` is `0.00463–0.00479 ms/call` (`factor 1.00`, budget `0.10 ms`).
- `pnpm check --browser=none`: pass in `12 s` (`17/17` repo checks; `@arcward/web:test:node` `268/268` files, `1,528/1,528` tests; lint, typecheck and build pass). The full GPU `pnpm check` runs on `[gpu-lock]`.
- **Full `pnpm check` (Chromium-only slot, `pnpm install --frozen-lockfile --prefer-offline`):** I merged latest `origin/main`, then **`pnpm check passed on ab4991788 in 84 s`**:
  - `17/17` repo checks;
  - `@arcward/web:test:node`: `268/268` files, `1,528/1,528` tests, plus lint, typecheck and build;
  - `@arcward/web:test:browser`: `chromium-isolated` `94/94` files, `243/243` tests; copy config `22 passed | 1 skipped (23)` files, `72 passed | 2 skipped (74)` tests (the skip is the existing `skeleton-shared` copy fallback).
