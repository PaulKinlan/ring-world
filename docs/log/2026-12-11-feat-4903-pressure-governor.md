# 2026-12-11 web-pressure-governor (#4903)

Antigravity (`gemini-flash-next`, swarm `player-controller`). Task
`docs/tasks/web-pressure-governor.md`, idea W5 "Cool before it stutters", design
`docs/design/45-cool-before-it-stutters.md`.

## Step 1: Data finding

- Checked existing logs (`docs/log/2026-12-11-web-pressure-signal.md`,
  `docs/log/2026-12-11-web-pressure-signal-default-on.md`) and production telemetry summary
  reported in board `#12417`: live production `/admin/api/capabilities` shows real 4-core desktop
  users hitting `serious 40% / critical 40%` Compute Pressure while `web-pressure-signal` is
  recording on by default (`defaultEnabled: true`, desktop Chrome `cpu` source).
- Cloudflare Access service token credentials for `arcward.app/admin/api` are not configured in
  this environment, so direct remote `web.pressure.state` vs `render.interval` queries did not run
  locally. Flag remains opt-in (`?flags=pressure-governor`) per task spec and Design 45 so zero
  default traffic is affected.

## What was built

- `apps/web/src/pressure-governor/advice.ts`:
  Pure `pressureAdvice(history, now) -> -2 | -1 | 0 | 1` with Design 45 hysteresis thresholds:
  - `critical` sustained >= `3_000 ms` -> `-2` (step down two levels)
  - `serious` (or unbroken `serious`/`critical`) sustained >= `10_000 ms` -> `-1` (step down one level)
  - `nominal` / `fair` sustained >= `60_000 ms` -> `+1` (eligible to step up one level)
  - Otherwise `0` (immune to fast/medium square-wave oscillation, unsorted/non-finite timestamps, and unknown states).
- `apps/web/src/pressure-governor/configure.ts`:
  Lightweight pre-boot check capturing manual overrides (`?q=`, `?quality=`, `opts.quality`,
  `opts.preset`, `OFFER_STORAGE_KEY` choices) and benchmark locks (`?scale=fixed`, `?bench=`).
- `apps/web/src/pressure-governor/note.ts`:
  One-line `role="status"` manual popover (`PRESSURE_NOTE_ID = 'aw-pressure-note'`, matching
  `perf-offer/note.ts`, zero `innerHTML`, Clean View `aw-clean` hidden, `Open Options` and `Got it`
  buttons, auto-dismiss after `14_000 ms`).
- `apps/web/src/pressure-governor/boot.ts`:
  Runtime governor wired to `watchPressure` + 1 s interval + `render.interval` headroom tracker
  (`GOVERNOR_DEFAULTS.upBelowMs` / `upHoldMs` + `refreshFromIntervals`, `20_000 ms` staleness guard):
  - Never acts when quality is hand-picked at boot or changed manually at runtime (`onQualityChange`).
  - Steps across `ultra -> high -> medium -> low` (`persist: false`) when `four-tier-quality` is
    active, and feeds the `High`/`Low` switch otherwise; recovery never climbs above the session's
    initial automatic baseline and requires both 60 s of calm and fresh frame time headroom.
  - Re-anchors hold history after each step so sustained pressure cannot waterfall across tiers in a
    single interval, and resets state when `document.visibilityState === 'hidden'`.
- `apps/web/src/flags/web-pressure-governor.ts`:
  Opt-in `?flags=pressure-governor` flag (`defaultEnabled` unset), dynamically importing `boot.ts`
  inside `apply()` (`0 B` added to cold-boot bundle).
- `README.md`:
  Regenerated flags table via `pnpm --filter @arcward/web flags:doc` (`267` flags initially; synced to `269 flags, 128 on by default` after merging `origin/main` `ec09eb303`).

## Checks

- **Tests-first red check:** Observed `advice.test.ts` and `boot.test.ts` fail on missing modules before creating `advice.ts`, `configure.ts`, `note.ts`, `boot.ts`, and `flags/web-pressure-governor.ts`.
- **Off-GPU pre-merge check (`818513597`):** `pnpm exec biome check` (`7` files), `tsc --noEmit`, `5×` targeted Node (`26/26` per run), and `pnpm check --browser=none --no-shared-browser` (`16 s` uncached / `4 s` on `818513597`) passed.
- **Full uncached Chromium check (`6b34c0f1b`, `0` cached):**
  - `pnpm check --strict`: **`pnpm check passed on 6b34c0f1b in 292 s`** (`19/19` repo checks `2.9 s`; `@arcward/web:typecheck` / `@arcward/web:lint` / `@arcward/web:build` `2,671` modules / `@arcward/web:test:node` `333/333` files, `1,985/1,985` tests `44.8 s`; `@arcward/web:test:browser` `chromium-isolated` `114/114` files, `370/370` tests + `vitest.copy.config.ts` `chromium` `22 passed | 1 skipped (23)` files, `72 passed | 2 skipped (74)` tests `242.9 s`).
- **Repeated targeted Node suite (`5×` on `6b34c0f1b`):**
  `advice.test.ts` (`7`), `boot.test.ts` (`7`), `flags-doc.test.ts` (`4`), and `bundle-diet.test.ts` (`5`) passed `4/4` files, `23/23` tests per pass in `6.82 s`.
- **Live Playwright Chromium probe (`?flags=pressure-governor` on `127.0.0.1:4189`):**
  `PressureObserver` present (`typeof "function"`, `knownSources: ["cpu"]`), loads `/src/flags/web-pressure-governor.ts` and `/src/flags/web-pressure-signal.ts`, WebGPU `<canvas>` mounts, `#aw-pressure-note` stays hidden under nominal load, and `0` console/page errors occurred.
