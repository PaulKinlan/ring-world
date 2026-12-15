# 2026-12-15 — Defer `audio-director`, `flag-hub` & inactive `ambience-boot` out of `boot-features` (`#6564`)

- **Owner / Role:** `[antigravity render-post]`
- **Issue:** `#6564` (`Refs #5374`, `found, perf, size-M`)
- **Branch:** `antigravity/perf-6564-boot-features-defer` (from `origin/main@a544d1a3d`)

## Why

After `#6536` (WGSL strip), `#6539` (lazy render worldgen), and `#6546` (shared 8-worker chunk graph), the bare `/` `boot-features` chunk (`472,813 B` raw / `134,724 B` gz, loaded on both desktop and mobile/low-start) and `_virtual_arcward-default-boot-barrel` (`127,898 B` raw / `45,309 B` gz) still statically bundled three slices that are either interaction-gated or unreachable on default bare `/`:

1. `apps/web/src/audio-director/*` (`boot.ts`, `model/`, `runtime/`, `types.ts`): fetched immediately via `mountLazyFlag` even though no audio plays before the first user gesture.
2. `apps/web/src/flag-hub/*` (including the virtual `FLAG_HUB_CATALOG`) and `packages/ui/src/panels/flag-hub/panel.ts`: forced into the default barrel even though `showTrigger` is `false` on bare `/` and `packages/ui/src/lazy.ts` already lazy-loads `panel.ts` on open.
3. `apps/web/src/audio/ambience-boot.ts`: `apps/web/src/flags/audio-ambience.ts` returns `undefined` whenever both `audio-soundscape` and `audio-director` are active (the bare `/` default).

## What changed

1. `apps/web/dev/default-boot-barrel.ts` & `apps/web/dev/rolldown-chunks.ts`:
   - Removed `src/audio-director/boot.ts`, `src/audio/ambience-boot.ts`, `src/flag-hub/boot.ts`, and `../../packages/ui/src/panels/flag-hub/panel.ts` from `DEFAULT_BOOT_BARREL_MODULES`, replacing `src/flag-hub/boot.ts` with `src/flag-hub/stub.ts`.
   - Removed `audio-director` and `flag-hub` from `DEFAULT_MAIN_BOOT_DIRS`, added `flag-hub/stub.ts` to the stub group in `DEFAULT_MAIN_BOOT_RE`, and removed `audio/ambience-boot.ts` and `packages/ui/src/panels/flag-hub/panel.ts` from `DEFAULT_MAIN_BOOT_RE`.
2. `apps/web/src/flag-hub/stub.ts` (new, `134` LOC) & `apps/web/src/flags/flag-hub.ts`:
   - Follows the `photo-mode/stub.ts` + `controls-guide/stub.ts` pattern: explicit `?flags=flag-hub` loads `flag-hub/boot.ts` (`showTrigger: true`, high priority); default bare `/` loads `flag-hub/stub.ts`, which listens only for `Shift+F` (same guards as `shouldIgnoreFlagHubHotkey`) and `arcward:open-flag-hub`, upgrading to `attachFlagHub(app, { showTrigger: false })` and calling `setOpen(true)` on demand.
3. `apps/web/src/flags/audio-director.ts`:
   - Keeps `data-arcward-audio-director="on"` published synchronously at boot (so `weather`, `ambience`, and `soundscape` continue to suppress/duck immediately).
   - Uses the shared `createAudioGestureUnlock('flag.audio-director')` helper so the first user gesture (`pointerdown`/`touchend`/`click`/`keydown`) synchronously creates/resumes the shared `AudioContext` inside the gesture stack (preserving iOS Safari / `mobile-start` unlock), holds a temporary borrow across the async `import('../audio-director/boot.ts')`, and releases the hold after `attachAudioDirector` borrows it.
   - Defers `import('../audio-director/boot.ts')` until first unlock gesture, `Alt+Shift+D` (buffered `pendingToggleMute` applied on mount), `arcward:open-sound-mixer` / `arcward:open-audio-director`, or immediately via `mountLazyFlag` when opt-in `sound-mixer` is in `app.flags`.
   - Removes all `window`/`document` listeners and releases any temporary gesture hold idempotently on `stop()`.
   - Leaves `apps/web/src/audio-director/boot.ts` untouched (preserving `#6557` gain scaling).
4. Tests: updated `apps/web/dev/default-boot-barrel.test.ts`, `apps/web/vite.config.test.ts` (group + emitted-dist closure assertions), `apps/web/src/flags/flag-hub.test.ts` (implicit stub defer/open/cleanup), and `apps/web/src/flags/audio-flags-safety.test.ts` (sync attr, deferred load, zero listener leak on teardown).

## Measurements (`rm -rf apps/web/dist && pnpm --filter @arcward/web build`, gzip level 6)

| Metric | Before (`a544d1a3d`) | After (`#6564`) | Change |
| --- | ---: | ---: | ---: |
| `boot-features` raw / gz | `472,813 B` / `134,724 B` | `279,981 B` / `90,689 B` | **`−192,832 B` (`−40.8%`) / `−44,035 B` (`−32.7%`)** |
| `_virtual_arcward-default-boot-barrel` raw / gz | `127,898 B` / `45,309 B` | `40,237 B` / `15,771 B` | **`−87,661 B` (`−68.5%`) / `−29,538 B` (`−65.2%`)** |
| `boot-shell` raw / gz | `169,830 B` / `61,639 B` | `169,674 B` / `61,605 B` | `−156 B` / `−34 B` |
| `boot-audio` + `audio-shared` in bare `/` closure | `61,101 B` / `23,825 B` | `0 B` / `0 B` | **`−61,101 B` / `−23,825 B`** |
| `boot-ui` raw / gz | `84,990 B` / `27,369 B` | `100,481 B` / `32,945 B` | `+15,491 B` / `+5,576 B` |
| `U(preloads, default-boot-barrel)` files | `21` | `19` | **`−2`** |
| `U(preloads, default-boot-barrel)` raw | `1,543,779 B` | `1,217,244 B` | **`−326,535 B` (`−21.2%`)** |
| `U(preloads, default-boot-barrel)` gz | `537,390 B` | `445,490 B` | **`−91,900 B` (`−89.7 KiB`, `−17.1%`)** |
| `bootClosure` (`<= 80`) | `72` | `70` | **`−2`** |
| `preloads` (`<= 10`) | `8` | `8` | `0` |
| `jsAssets` (`<= 830`) | `668` | `672` | `+4` |

Standalone deferred lazy chunks emitted outside the bare `/` closure:
- `audio-director/boot.ts` (`56` srcs): `145,464 B` raw / `34,362 B` gz
- `flag-hub/boot.ts` (`5` srcs, incl. `FLAG_HUB_CATALOG`): `88,304 B` raw / `27,701 B` gz
- `panels/flag-hub/panel.ts` (`1` src): `27,366 B` raw / `6,285 B` gz
- `audio/ambience-boot.ts` (`1` src): `4,417 B` raw / `2,052 B` gz

`tools/check/src/ratchets/bundle-budget.ts` is left untouched; tightening `boot-features` budget is deferred to a follow-up ratchet PR.

## Checks

- Stage 1 off-GPU (`CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`, `0` Chromium): recorded on the PR.
- Stage 2 browser check (`pnpm check --strict`): pending `[chromium-slot]`.
