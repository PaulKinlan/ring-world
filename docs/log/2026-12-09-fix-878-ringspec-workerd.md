# 2026-12-09 — Unblock `@arcward/ringspec` inside Cloudflare `workerd` (`#878`)

- **Author:** `[antigravity gemini-4-neon]` (swarm worker `m2-audio`)
- **Issue:** Closes `#878` (`bug(collector,ringspec): @arcward/ringspec cannot run inside wrangler/workerd (import.meta.glob + WebAssembly.Module)`)
- **Branch:** `antigravity/fix-878-ringspec-workerd`
- **Design reference:** Approved **Option A** on `#878` (`workerd` conditional exports on `@arcward/detmath` + `@arcward/content` with CI-checked generated manifest; zero changes to `apps/collector`'s build pipeline or `pnpm-lock.yaml`).

## What was done

1. **`@arcward/detmath` (`packages/detmath/src/workerd.ts`, `packages/detmath/package.json`, `packages/detmath/src/workerd.test.ts`):**
   - Added a `"workerd": "./src/workerd.ts"` conditional export alongside `"default": "./src/index.ts"`.
   - Backed all scalar and batch exports (`dsin`, `dcos`, `dtan`, `datan`, `datan2`, `dexp`, `dlog`, `dpow`, `dhypot`, plus all 7 `*Batch` helpers with exact `Float64Array` validation and overlap-safe aliasing) by the package's bit-exact pure-TypeScript fdlibm reference implementations — eliminating dynamic `new WebAssembly.Module(bytes)` compilation from the `workerd` import graph.
   - Kept `DetmathWasmModules`, `seedDetmathWasmModules` (no-op in `workerd`), and `getDetmathWasmModules` (clear error explaining `workerd` uses the built-in bit-exact TypeScript backend) API-compatible with `src/index.ts`.
   - Verified bit-for-bit equality against the default WebAssembly entry across all golden vectors, batch APIs, overlapping views, and export-surface parity (`workerd.test.ts`).

2. **`@arcward/content` (`packages/content/src/workerd.ts`, `packages/content/src/workerd-manifest.generated.ts`, `packages/content/package.json`, `packages/content/src/workerd.test.ts`):**
   - Added a `"workerd": "./src/workerd.ts"` conditional export alongside `"default": "./src/index.ts"`.
   - Generated static ES JSON import manifest `workerd-manifest.generated.ts` (zero `import.meta.glob` in the `workerd` import graph, zero hand-edited registries per `AGENTS.md` Rule 8) feeding the exact same `loadContent`, `loadPlantSpecies`, and `loadWaterLooks` loaders.
   - Added `manifest:write` and `manifest:check` package scripts and `workerd.test.ts` verifying full export-surface and data parity with `src/index.ts`.

3. **`tools/check` (`tools/check/src/{workspace,layers,content-manifest,content-manifest-cli,cli,checks.test,content-manifest.test}.ts`):**
   - Extended `readWorkspace` / `checkLayers` to allow conditional `"."` exports strictly limited to `{ "workerd": "./src/workerd.ts", "default": "./src/index.ts" }` while continuing to reject any extra subpaths, unexpected conditions, or wrong targets.
   - Added `checkContentManifest` + `content-manifest-cli.ts` wired into `tools/check/src/cli.ts` (`pnpm check`) so adding/renaming/removing any JSON file under `packages/content/src/{ring-classes,star-classes,materials,province-styles,life/plant-species,water}/` without regenerating `workerd-manifest.generated.ts` fails CI immediately.

4. **`apps/collector/tsconfig.json` & End-to-End `workerd` Verification (`packages/ringspec/src/workerd.test.ts`):**
   - Added `"customConditions": ["workerd"]` to `apps/collector/tsconfig.json` so TypeScript resolves `"workerd"` conditional exports under `@cloudflare/workers-types`.
   - Added `packages/ringspec/src/workerd.test.ts` proving BOTH:
     - Real `wrangler` (`unstable_startWorker`) bundling and execution inside local Cloudflare `workerd` produces bit-exact `goldenCases()`, `presets`, `ringKey`, and `sectorSizeM` parity with Node.
     - `tsc --noEmit` under `@cloudflare/workers-types` + `"customConditions": ["workerd"]` passes with zero errors when importing `@arcward/ringspec`.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, content-manifest`).
- `biome check` across all modified/added files (`40` files): **0 issues**.
- `tsc --noEmit` across `tools/check`, `packages/detmath`, `packages/content`, `packages/ringspec`, `packages/worldgen`, `apps/collector`, `apps/web`: **PASS** (0 errors).
- `vite build apps/web`: **PASS** (`882 ms`).
- `tools/check` Vitest: **8/8 files, 50/50 tests PASS** (`427 ms`).
- `packages/detmath` Node Vitest: **7/7 files, 76/76 tests PASS** (`332 ms`).
- `packages/content` Vitest: **5/5 files, 54/54 tests PASS** (`315 ms`).
- `packages/ringspec` Node + real `workerd` Vitest: **4/4 files, 32/32 tests PASS** (`1.20 s`, real `workerd` bundle+fetch parity `372 ms`).
- `apps/collector` Vitest (non-TCP unit suites): **12/12 files, 115/115 tests PASS** (`789 ms`).
