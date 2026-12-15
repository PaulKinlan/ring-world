# 2026-12-14: Replace eager `discoverSystems()` in `webmcp/shadow-world` and isolate dormant `sim-shared` chunks (#6309)

## Why

Follow-up filed from `#6303` (`PR #6310`). Even after detaching `survival-death` from `packages/sim/src/worker.ts`:

1. `apps/web/src/webmcp/shadow-world.ts` statically imported `discoverSystems` (`import.meta.glob('../*/system.ts', { eager: true })`) from `@arcward/sim` to filter `['player', 'fly', 'craft', 'water', 'thermals', 'clock']`, pulling all 24 simulation systems into `@arcward/web`'s main `sim-shared` bundle (`459.6 KiB` raw / `156.7 KiB` gzip).
2. In the worker bundle (`target: 'worker'`), `apps/web/vite.config.ts` (`SIM_SHARED_GROUP`) pooled all shared `packages/sim/src/**` modules (`minShareCount: 2`) into one `sim-shared` chunk (`322.1 KiB` raw / `112.3 KiB` gzip), forcing `sim-boot` to download and parse dormant opt-in subsystems (`transit`, `survival`, `inventory`, `pump-basin`, `agent-api`, `sidekick-terraform`, `sidekick`, `cairns`, `ring-repairs`).
3. Two static edges inside `packages/sim` also dragged dormant `thermals` (`100.4 KiB` source) and `weather-terminator` (`47.5 KiB` source) into `worker.ts`: `upcoming/forecast.ts` imported `upcoming/upcoming.ts` (all 7 providers) instead of calling `migrationProvider` directly, and `craft/system.ts` imported `thermals/state.ts` solely to read glider speed for suit energy regen.

## Changes

- **`packages/sim/src/core/systems-core.ts` (`discoverCoreSystems`, `sortSystems`, `CORE_SYSTEM_IDS`) & `packages/sim/src/core/{systems-lazy,public}.ts`:** Split synchronous core system discovery out of `systems-lazy.ts` so main-thread callers do not pull `default-lazy-systems.ts`.
- **`packages/sim/src/thermals/public.ts` (`thermalsSystem`), `apps/web/src/webmcp/shadow-world.ts`:** Replaced eager `discoverSystems()` with `discoverCoreSystems()` + `thermalsSystem` ordered via `sortSystems()`, retaining identical `['clock', 'water', 'fly', 'player', 'craft', 'thermals']` behavior without bundling the remaining 18 sim systems into `@arcward/web`.
- **`packages/sim/src/upcoming/query.ts`, `upcoming.ts`, `forecast.ts`:** Extracted `runUpcomingProviders` so `forecastMigrations` queries only `migrationProvider`, dropping `thermals`, `weather-terminator`, `flowering-events`, and `light-events` from `worker.ts`.
- **`packages/sim/src/craft/control.ts`, `craft/system.ts`, `thermals/system.ts`:** Passed active MV2 glider speed via `setGliderControllingView` / `getGliderControllingSpeedMps` in `craft/control.ts` so `craft/system.ts` no longer imports `thermals/state.ts`.
- **`apps/web/vite.config.ts` (`SIM_OPTIN_SHARED_GROUP`, `target === 'worker'`):** Split dormant opt-in `@arcward/sim` subsystems into `sim-optin-shared` (`priority: 17`) ahead of `sim-shared` (`priority: 15`) so `sim-boot` never loads opt-in shared code on bare `/`.
- **Tests:** Added regression coverage in `apps/web/vite.config.test.ts`, `apps/web/src/webmcp/webmcp.test.ts`, and `packages/sim/src/core/systems-lazy.test.ts`.

## Measurements (`@arcward/web build` + `bench:lifecycle`, Node V8 cold ESM parse)

Measured against `origin/main@42912e08b` (`apps/web` Vite production build + `pnpm --filter @arcward/web bench:lifecycle`):

| Metric | Before (`42912e08b`) | After (`#6309`) | Delta |
| --- | --- | --- | --- |
| Worker `sim-shared` chunk | `322.1 KiB` raw / `112.3 KiB` gz | `179.1 KiB` raw / `64.5 KiB` gz | **`-143.0 KiB` raw (`-47.8 KiB` gz, `-44.4%`)** |
| Worker `sim-boot` entry chunk | `87.7 KiB` raw / `33.2 KiB` gz | `57.7 KiB` raw / `21.5 KiB` gz | **`-30.0 KiB` raw (`-11.7 KiB` gz, `-34.2%`)** |
| Worker `sim-boot` closure (`8` chunks) | `1032.5 KiB` raw / `391.8 KiB` gz | `858.9 KiB` raw / `332.1 KiB` gz | **`-173.6 KiB` raw (`-59.7 KiB` gz, `-16.8%`)** |
| Worker `sim-boot` WASM units | `41` (`41u`) | `37` (`37u`) | **`-4` dormant WASM units** |
| `graph[sim]` `coldParseMs` | `12.559 ms` | `9.663 ms` | **`-2.896 ms` (`-23.1%`)** |
| `bench:lifecycle` `sim-boot` mean | `13.2226 ms` (`76.68 Hz`) | `9.7076 ms` (`103.31 Hz`) | **`-3.515 ms` (`-26.6%`)** |
| Main `sim-shared` chunk | `459.6 KiB` raw / `156.7 KiB` gz | `193.5 KiB` raw / `69.0 KiB` gz | **`-266.1 KiB` raw (`-87.7 KiB` gz, `-57.9%`)** |
