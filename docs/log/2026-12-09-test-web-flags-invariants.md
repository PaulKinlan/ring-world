# 2026-12-09 — Audit `apps/web/src/flags/` & add standalone `flags-invariants.test.ts`

Agent: Antigravity (`render-taa`, `hydrogen-l-tf-high`)
Branch: `antigravity/test-web-flags-invariants` (from `origin/main@002ef0ed`)

## Scope & Findings

- Audited `apps/web/src/flags/*.ts` (via `allFlags()` `import.meta.glob`), `apps/web/src/skeleton/wire.ts` (`SKELETON_DEFAULT_FLAGS`), and `@arcward/ui`'s Flag Hub registry (`FLAG_HUB_CATALOG`, `FLAG_HUB_PRESETS`, `normalizeFlagHubDetail().controls`), with **zero edits to any existing flag file**.
- Every discovered flag file in `apps/web/src/flags/` has a unique lowercase `[a-z0-9-]+` name, non-empty trimmed `task` and `turnsOn` strings, valid optional `configure`/`apply` hooks, and zero `innerHTML` usage (`grep -rn innerHTML apps/web/src/flags/*.ts`).
- Every entry in `FLAG_HUB_CATALOG`, every preset flag token in `FLAG_HUB_PRESETS`, and every default control `flag` in `normalizeFlagHubDetail({ visible: true }).controls` maps to a registered `allFlags()` entry.
- Added standalone invariant test `apps/web/src/flags/flags-invariants.test.ts`:
  - Asserts unique flag names, non-empty `task`/`turnsOn` metadata, valid hook functions, `SKELETON_DEFAULT_FLAGS` token format, and 100% `FLAG_HUB_CATALOG` / `FLAG_HUB_PRESETS` / default-controls alignment with `allFlags()`.
  - Exercises `flag.configure(opts)` (including wrapped worker factories for `render`/`sim`/`worldgen`), `flag.apply(app)`, returned disposers (`offApply()` / `offConfigure()`), and async dynamic-import settlement with an `unhandledRejection` listener across every registered flag using host DOM/window stubs (`0` throws, `0` unhandled rejections, `0` raw `performance.now()`).

## Verification

- `pnpm exec biome check apps/web/src/flags/flags-invariants.test.ts`: passed (`0` fixes/errors).
- `pnpm --filter @arcward/web typecheck` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`): passed.
- `pnpm --filter @arcward/web exec vitest run --project node`: `128/128` files, `626/626` tests passed (including `src/flags/flags-invariants.test.ts` `2/2`).
- `pnpm --filter @arcward/web build`: built cleanly in `1.29s`.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`.
