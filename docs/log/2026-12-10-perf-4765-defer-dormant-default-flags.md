# 2026-12-10 — Defer Dormant Default-On Flags Off Bare `/` Main Thread (`Refs #4765` Slice #2a)

- **Agent:** `[antigravity auto]` (`render-terrain`)
- **Branch:** `antigravity/perf-4765-defer-dormant-default-flags`
- **Scope (`11` files, 100% disjoint from `bundle-diet.test.ts` and Slice #3 flags):**
  - `apps/web/src/flags/hydro-skimmer.ts`: replaces eager bare-`/` `import('../hydro-skimmer/boot.ts')` (which pulled `@arcward/sim` + `@arcward/worldgen` + an idle `requestAnimationFrame` loop onto bare `/`) with a tiny zero-dep capture-phase `keydown` stub (`Alt+Shift+Home` toggle, `Alt+Shift+/` skim preview) using `keyboard-guards.ts`. Explicit `?flags=hydro-skimmer` still loads immediately with `initialVisible: true`.
  - `apps/web/src/flags/coriolis-hops.ts`: same zero-dep deferred stub (`Alt+Shift+\` toggle, `Alt+Shift+-` hop preview); keeps `@arcward/sim` + `coriolis-hops/boot.ts` off bare `/`.
  - `apps/web/src/flags/rim-ascender.ts`: same zero-dep deferred stub (`Alt+Shift+'` toggle, `Alt+Shift+\`` 3-phase preview); keeps `@arcward/sim` + `rim-ascender/boot.ts` off bare `/`.
  - `apps/web/src/flags/world-lab.ts`, `apps/web/src/world-lab/boot.ts`, `apps/web/src/world-lab/boot.test.ts`: keeps `@arcward/worldgen` (`listWorldGenerators()`) + `world-lab/boot.ts` off bare `/` until `Alt+Shift+0`, `arcward:open-world-lab`, `arcward:world-lab-apply`, or explicit `?flags=world-lab`; added optional additive `openOnStart?: boolean` to `AttachWorldLabOptions` + unit test so `Alt+Shift+0` opens the dialog immediately on first keypress.
  - `apps/web/src/flags/craft.ts`, `apps/web/src/craft/audio.ts`, `apps/web/src/craft/audio.test.ts`: keeps `craft/controller.ts` and `craft/audio.ts` (`@arcward/audio`) off bare `/` until Craft activation (`setCraftTier`, `setCraftReducedMotion`, or active non-default sim `'craft'` telemetry); explicit `?flags=craft` still attaches the controller eagerly while deferring `@arcward/audio` until craft activates; added optional additive `unlockOnAttach?: boolean` to `AttachCraftAudioOptions` + unit test.
  - `apps/web/src/flags/defer-dormant-defaults.test.ts` (new): unit test suite proving zero imports on bare `/` boot, hotkey guard enforcement, toggle + preview wake-up, explicit `?flags=<name>` eager load, `world-lab` apply replay, `craft` deferred controller/audio split, and clean teardown (with `await vi.dynamicImportSettled()`).
  - `docs/log/2026-12-10-perf-4765-defer-dormant-default-flags.md` (this log).

## Measured Cold Main-Thread JS Deferred Off Bare `/` (`apps/web/dist/assets`)

Baseline `vite build` static dependency closures of the 6 deferred dynamic imports previously fired eagerly on every bare `/` boot:

| Deferred import | Self chunk | Static closure raw / gzip | Heavy workspace package(s) pulled |
| --- | --- | --- | --- |
| `hydro-skimmer/boot.ts` | `9.2 kB` | `2,745.4 kB` / `869.2 kB` gz | `@arcward/sim` (`622.9 kB`), `@arcward/worldgen` (`1,007.2 kB`) |
| `coriolis-hops/boot.ts` | `6.2 kB` | `2,742.4 kB` / `868.0 kB` gz | `@arcward/sim`, `@arcward/worldgen` |
| `rim-ascender/boot.ts` | `8.6 kB` | `2,744.8 kB` / `868.8 kB` gz | `@arcward/sim`, `@arcward/worldgen` |
| `world-lab/boot.ts` | `3.2 kB` | `2,116.5 kB` / `656.7 kB` gz | `@arcward/worldgen` (`1,007.2 kB`) |
| `craft/controller.ts` | `7.0 kB` | `242.5 kB` / `85.9 kB` gz | `frame-yield` (`234.6 kB`) |
| `craft/audio.ts` | `1.1 kB` | `1,018.0 kB` / `358.8 kB` gz | `@arcward/audio` (`781.4 kB` / `275.2 kB` gz) |
| **Union (16 chunks)** | **`35.3 kB`** | **`3,553.0 kB` / `1,155.3 kB` gz** | Removes `@arcward/worldgen`, `@arcward/sim`, and `@arcward/audio` eager pulls from these 5 dormant flags + eliminates 3 idle `requestAnimationFrame` loops on bare `/` |

## Verification

- `src/flags/defer-dormant-defaults.test.ts --repeats 5`: **`4/4` × 5 PASS** (`324 ms`).
- Targeted suite (`core-graduation-w2/w6/w7`, `clean-view-coverage`, `world-lab/boot`, `craft/{audio,craft}`, `hydro-skimmer`, `coriolis-hops`, `rim-ascender`): **`10/10` files / `42/42` tests PASS** (`2.11 s`).
- Off-GPU `pnpm check --browser=none`: **PASS in `9 s`** (`19/19` repo checks incl. `ip-hygiene`, `hud-z-ladder`, `test-hygiene` Gate 3; `@arcward/web` `lint` `972` files, `typecheck`, `build` PASS, `test:node` **`273/273` files / `1,549/1,549` tests** in `5.08 s`).
- Part-1 Audit follow-ups (`#11893`): added `subscribeCraftTelemetry` audio wake + pre-create `stopped` guard in `flags/craft.ts`, moved `detachStub()` inside `.then(...)` + added `app.started` rejection handler in `flags/world-lab.ts`, and added unit tests covering both paths in `defer-dormant-defaults.test.ts`.
- Full `[chromium-slot]` uncached `pnpm check` on `2c36c8be0` (merged with `origin/main` `68ddc56d2` post-`#4770`):
  - **`pnpm check passed on 2c36c8be0 in 57 s`**:
    - `19/19` repo checks (`3.1 s`)
    - `@arcward/web`: `lint` (`977` files), `typecheck`, `build`, `test:node` **`273/273` files / `1,549/1,549` tests** (incl. `bundle-diet.test.ts` `3/3` and `defer-dormant-defaults.test.ts` `4/4`)
    - `@arcward/web:test:browser` (`39.0 s`, uncached): `chromium-isolated` **`96/96` files / `257/257` tests**, `vitest.copy.config.ts` **`22/23` files / `72/74` tests** (pre-existing `skeleton-shared.browser.test.ts` skip).
