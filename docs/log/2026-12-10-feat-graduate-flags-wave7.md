# 2026-12-10 — Flag Graduation Wave 7: Ring-Native Travel Mechanics

- **Author:** `[antigravity opus-5.5-high]` (`worldgen-terrain`)
- **Branch:** `antigravity/feat-graduate-flags-wave7` (off `origin/main` `c6667ebad`)
- **Decision:** `2026-12-09-graduate-flags-to-core-with-options` (Paul: "I don't want so much to be behind flags. I want them in core").

## What changed

Three travel-mechanic flags are now `defaultEnabled: true` (`251 flags, 51 -> 54 on by default`):

| Flag | Toggle | Preview |
| --- | --- | --- |
| `coriolis-hops` | `Alt+Shift+\` | `Alt+Shift+-` hop preview |
| `rim-ascender` | `Alt+Shift+'` | ``Alt+Shift+` `` 3-phase preview |
| `hydro-skimmer` | `Alt+Shift+Home` | `Alt+Shift+/` skim preview |

### Hidden until the hotkey on a default boot

The coordinator's brief (`#11685`) assumed all five candidates were dormant at boot. Reading the code showed none were (`#11694`):

- `coriolis-hops`, `rim-ascender` and `hydro-skimmer` started with `let visible = true`. Their first `sampleNow()` dispatched `{ active: true, visible: true }`, and `mountUi` → `discoverPanels()` (`packages/ui/src/mount.ts:75`) mounts every `@arcward/ui` panel, so each gauge appeared as soon as its flag attached. Their browser tests (`coriolis-hops.browser.test.ts:33`, `rim-ascender.browser.test.ts:28`) assert exactly that.
- `audio-compass` mounts a visible `.aw-ac-pill` launcher (`boot.ts:808-826`). `photo-studio` appends a visible `Photo Studio · Alt+Shift+9` trigger to `body` (`boot.ts:1094-1123`). Both were left out of this wave.

The fix is small and changes nothing for existing users:

- Each of the three `attach*` functions takes a new `initialVisible?: boolean` option, defaulting to `true`. Explicit callers and the existing tests behave as before.
- Each flag file passes `initialVisible: isExplicitFlag(app, NAME)`, which checks `app.address.flags` (the link's own `?flags=`). On a default boot the gauge starts hidden and the toggle or preview hotkey reveals it. A `?flags=<name>` link still shows it straight away.

The 10 Hz sampling loop still runs on default boots (`sampleNow` measures `0.0009–0.0018 ms`/call). Gating it on `visible` is a possible follow-up.

## Files

- `apps/web/src/flags/{coriolis-hops,rim-ascender,hydro-skimmer}.ts`: `defaultEnabled: true` + `initialVisible`
- `apps/web/src/{coriolis-hops,rim-ascender,hydro-skimmer}/boot.ts`: `initialVisible` option
- `apps/web/src/{coriolis-hops,rim-ascender,hydro-skimmer}/*.test.ts`: `defaultEnabled` assertions flipped from `undefined` to `true`
- `apps/web/src/flags/core-graduation-w7.test.ts` (new):
  - registration, lazy `import()` and no eager heavy imports;
  - default activation plus `no-`/`-` opt-outs;
  - `initialVisible: false` hidden → toggle → visible, while the default stays visible;
  - zero `/r/` fetches, with `vi.dynamicImportSettled()` in `afterEach` and before the assertion (`#4723` pattern).
- `README.md`: regenerated with `pnpm --filter @arcward/web run flags:doc` (`251 flags, 54 on by default.`)

## Options Drawer sync (after `PR #4728`)

- `apps/web/src/options-drawer/preferences.ts`: `coriolis-hops`, `rim-ascender` and `hydro-skimmer` are now `defaultOn: true`, which satisfies the `#4728` anti-drift test.
- `apps/web/src/options-drawer/options-drawer.test.ts`: all 6 Ring Travel Pack flags are now core defaults, so the pack starts pressed at `6/6` (it was `3/6`) and Reset restores `6/6`. I rewrote the pack section around that. It still checks:
  - click-all-off (`0/6`, `craft` queues 1 reload);
  - click-all-on (`6/6`; live flags applied);
  - single opt-out (`5/6`; `coriolis-hops` stopped);
  - all-off stopping the live ones (`rim-ascender`, `chord-drive`);
  - `toggleRingTravelPack`;
  - Reset.
  The helper assertions now check that the default count is `6`, plus a new `setRingTravelPackEnabled(defaults, false)` → `0` case.

## Checks

- `vitest --project node` on `core-graduation-w7` + `coriolis-hops` + `rim-ascender` + `hydro-skimmer`: `4/4` files, `19/19` tests pass.
- `pnpm check --browser=none`: passed in `17 s` (`17/17` repo checks; `@arcward/web` lint, typecheck, build, node `269/269` files / `1,531/1,531` tests).
- Full `pnpm check` on the `[chromium-slot]`, with latest `origin/main` merged in (`#4728`, `#4735`) and `pnpm install --frozen-lockfile` first: **`pnpm check passed on 1f07d2e6c in 50 s`**.
  - `17/17` repo checks.
  - `@arcward/web` node: `269/269` files, `1,532/1,532` tests, plus lint, typecheck and build.
  - `@arcward/web:test:browser` `chromium-isolated`: `94/94` files, `243/243` tests (includes `bare-launchers` and `mobile/integration` thumb zones).
  - Copy config: `22/23` files, `72/74` tests (the existing `skeleton-shared` skip).
