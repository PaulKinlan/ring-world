# 2026-12-10: Workspace `"sideEffects"` Tree-Shaking Metadata (`Refs #4765`)

- **Tool / Model:** Antigravity (`render-taa` swarm worker)
- **Branch:** `antigravity/perf-4765-sideeffects-false` (based on `origin/main` @ `5fd1e9c59`)
- **Refs:** `#4765` (Cold-Boot JS & Worker Bundle Diet — `"sideEffects"` slice)

## What Changed

Added explicit `"sideEffects"` metadata to `13` audited workspace `package.json` manifests (zero runtime source edits, zero `pnpm-lock.yaml` changes) and added a regression guard in `apps/web/src/skeleton/bundle-diet.test.ts`:

- **`"sideEffects": false` (`12` verified side-effect-free packages):**
  - `packages/address/package.json`
  - `packages/content/package.json`
  - `packages/detmath/package.json`
  - `packages/input/package.json`
  - `packages/light/package.json`
  - `packages/noise/package.json`
  - `packages/obs/package.json`
  - `packages/perfkit/package.json`
  - `packages/ringspec/package.json`
  - `packages/rng/package.json`
  - `packages/sim/package.json`
  - `packages/transport/package.json`
- **Scoped AudioWorklet `"sideEffects"` (`1` package):**
  - `packages/audio/package.json`: `"sideEffects": ["./src/*/worklet.ts", "./src/worklet/*.ts"]` — preserves all `37` AudioWorklet `registerProcessor(...)` modules while unlocking tree-shaking across the remaining `300+` audio source modules.
- **Guard test:**
  - `apps/web/src/skeleton/bundle-diet.test.ts`: verifies `"sideEffects": false` on all `12` pure packages, verifies `packages/audio/package.json`'s worklet globs, and scans `packages/audio/src/**/*.ts` so any future AudioWorklet registering a processor outside those globs fails immediately.

## AST Side-Effect Audit & Explicit Exclusions

Parsed every non-test `.ts` file across all `14` runtime candidate packages (`stripTypeScriptTypes` + Vite `parseAst`), inspecting every top-level statement, bare import, mutable exported `Map`/`Set`/`WeakMap`/`WeakSet`, and global/DOM/worker identifier reference:

- **`12` pure packages (`address`, `content`, `detmath`, `input`, `light`, `noise`, `obs`, `perfkit`, `ringspec`, `rng`, `sim`, `transport`):** Zero runtime bare imports, zero mutable exported registries, zero global/DOM/network mutations on module import. Only internal lookup-table initializers (`POW2`, `GX`/`GY`, `B64_LUT`), pure schema-support assertions (`content`), and worker test fixtures loaded as standalone entry points (`new Worker(new URL(...))`).
- **`packages/audio`:** Zero mutable exported registries; only top-level side effects in runtime code are `37` `registerProcessor(...)` calls across `src/*/worklet.ts` and `src/worklet/wind.ts`, all covered by `["./src/*/worklet.ts", "./src/worklet/*.ts"]`.
- **Intentionally excluded (`5` packages):**
  - `packages/core/package.json`: stays isolated per `AGENTS.md`.
  - `packages/ui/package.json`: owned by `PR #4773` (`antigravity/perf-4765-ui-lazy-panels`).
  - `packages/render/package.json`: active render PRs + pass discovery.
  - `packages/testkit/package.json`: dev-only test helper package (not bundled into production).
  - `packages/worldgen/package.json`: **unsafe without refactor** — AST + bundle inspection uncovered that `packages/worldgen/src/generators/registry.ts` registers all `26` world generators into `worldGeneratorStore` as a module-level side effect, and `resolveNonDefaultGenerator()` (called across `terrain/`, `overview/`, `climate/`, `life/`, `volume/`, `start-view-worker`, and `tinter`) relies on importing `@arcward/worldgen`'s barrel to run `registry.ts`. Marking `worldgen` side-effect-free without explicit registration would silently strip non-default generators (O'Neill cylinders, archipelago, etc.) from `start-view-worker` and `tinter`.

## Measurements (`apps/web/dist`, `origin/main` @ `5fd1e9c59` vs this branch)

Measured with `pnpm --filter @arcward/web build` and Node `zlib.gzipSync(..., { level: 9 })`:

| Artifact / Graph | Before (`5fd1e9c59`) raw / gz | After raw / gz | Delta (raw / gz) |
| --- | ---: | ---: | ---: |
| Cold-boot HTML `<modulepreload>` JS total | `426,285 B` (`416.29 KiB`) / `139,375 B` (`136.11 KiB`) | `398,399 B` (`389.06 KiB`) / `132,565 B` (`129.46 KiB`) | **`-27,886 B` (`-6.5%`) / `-6,810 B` (`-4.9%`)** |
| `frame-yield-*.js` (shared cold-boot chunk) | `212,563 B` (`207.58 KiB`) / `76,007 B` (`74.23 KiB`) | `150,308 B` (`146.79 KiB`) / `55,975 B` (`54.66 KiB`) | **`-62,255 B` (`-29.3%`) / `-20,032 B` (`-26.4%`)** |
| `start-view-worker-*.js` (boot-critical worker) | `650,918 B` (`635.66 KiB`) / `213,148 B` (`208.15 KiB`) | `598,231 B` (`584.21 KiB`) / `194,058 B` (`189.51 KiB`) | **`-52,687 B` (`-8.1%`) / `-19,090 B` (`-9.0%`)** |
| `net-*.js` (multiplayer net worker) | `141,357 B` (`138.04 KiB`) / `41,436 B` (`40.46 KiB`) | `90,783 B` (`88.66 KiB`) / `25,984 B` (`25.38 KiB`) | **`-50,574 B` (`-35.8%`) / `-15,452 B` (`-37.3%`)** |
| `site-worker-*.js` (model siting worker) | `88,336 B` (`86.27 KiB`) / `32,115 B` (`31.36 KiB`) | `38,921 B` (`38.01 KiB`) / `17,302 B` (`16.90 KiB`) | **`-49,415 B` (`-55.9%`) / `-14,813 B` (`-46.1%`)** |
| All `apps/web/dist/assets/*.js` | `20,008,130 B` / `6,438,547 B` (`249` files) | `19,836,611 B` / `6,400,921 B` (`285` files) | **`-171,519 B` / `-37,626 B`** |

Source-map audit of `frame-yield-*.js`:
- `@arcward/transport` source dropped **`51.1 KiB -> 9.7 KiB`** (`ws-port.ts`, `job-pool.ts`, `link-quality.ts`, `presence-wire.ts` tree-shaken out of cold boot).
- `@arcward/content` source dropped **`43.2 KiB -> 26.6 KiB`** (`life/load.ts`, plant species JSON, and water looks JSON tree-shaken out of cold boot).

## Follow-Up Findings (Out of Scope for This PR)

1. **Dynamic namespace imports retain `@arcward/light` (`91.3 KiB` source + `77.4 KiB` `@arcward/detmath`) inside cold-boot `frame-yield-*.js`:** `apps/web/src/audio-director/boot.ts`, `apps/web/src/audio/soundscape-boot.ts`, `apps/web/src/audio/stings-boot.ts`, and `apps/web/src/flags/ui-adaptive-scrim.ts` call `import('@arcward/light')` as a namespace object, forcing Rolldown to retain every `@arcward/light` export (`artificial`, `spectacle`, `lightWgsl`, `detmath` WASM) in the shared chunk. Once `PR #4773` lands, narrowing those `4` dynamic imports (plus `@arcward/audio` namespace imports) will immediately reap much larger tree-shaking savings on top of this PR's `"sideEffects"` metadata.
2. **`@arcward/worldgen` explicit generator registration:** Refactoring `worldGeneratorStore` to lazy/explicit registration (instead of relying on barrel execution of `generators/registry.ts`) will unlock `"sideEffects": false` on `@arcward/worldgen` and trim another `~433 KiB` raw / `~132 KiB` gz off `start-view-worker` and `~373 KiB` raw / `~112 KiB` gz off `tinter`.

## Verification

- `pnpm --filter @arcward/collector build`: PASS (`collector dry-run build passed`).
- `pnpm --filter @arcward/web build`: PASS (`built in 1.5s`, `0` new warnings).
- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/bundle-diet.test.ts`: PASS (`4/4` tests in `13 ms`).
- `pnpm check --browser=none --no-shared-browser`: **`pnpm check passed on bc97df16e in 80 s`** (`19/19` repo checks, `59/59` Turbo tasks across all `20` affected workspace packages — `lint`, `typecheck`, `test:node`, `@arcward/web` + `@arcward/collector` `build`).
- Full uncached `[chromium-slot]` `pnpm check` (post-`70f345b3a` merge): **`pnpm check passed on 1e9d65848 in 74 s`** (`19/19` repo checks in `3.7 s`, `59/59` main Turbo tasks, and **`9/9` uncached browser suites (`0` cached) in `22.4 s`** covering `@arcward/{audio,detmath,input,noise,obs,ringspec,rng,sim,transport}`, incl. `@arcward/audio:test:browser` `14/14` / `32/32` and `@arcward/sim:test:browser` `1/1` / `3/3`).
