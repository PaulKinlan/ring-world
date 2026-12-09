# Log: 2026-12-09 — `web-flag-hub-flag` (`#1413`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`swarm-light`)
- **Task:** `docs/tasks/web-flag-hub-flag.md` (`#1413`, Wave-23, `?flags=flag-hub`)
- **Branch:** `antigravity/feat-web-flag-hub`

## What Was Built

1. **`docs/tasks/web-flag-hub-flag.md`:** Task specification defining `?flags=flag-hub` ownership (`apps/web/src/flags/flag-hub{.ts,.test.ts}`, `apps/web/src/flag-hub/**`), `0.05 ms` URL builder budget, and keyboard/URL integration invariants.
2. **`apps/web/src/flags/flag-hub.ts` & `flag-hub.test.ts`:**
   - Registers the canonical `'flag-hub'` feature flag using dynamic lazy `import('../flag-hub/boot.ts')` so default boot pays zero cost when `?flags=flag-hub` is absent.
   - Deliberately avoids static runtime imports of `apps/web/src/skeleton/flags.ts` so `allFlags()` stays cycle-free.
3. **`apps/web/src/flag-hub/{types,url,boot}.ts` & `boot.test.ts`:**
   - `sanitizeFlagList` normalizes lowercase deduplicated valid flag tokens matching `/^[a-z0-9-]+$/`.
   - `buildFlagHubUrl` computes canonical `/r/<ring>/...` URLs via `addressFromView` + `formatAddress` + `appendKeptQueryExtras` (preserving live position/look, `q=`, `telemetry=`, `tour=1`, and `#hash`) with a fallback `URLSearchParams` path before `app.spec` resolves.
   - `attachFlagHub` publishes `arcward:flag-hub` state snapshots (`activeFlags`, `availableFlags`, `urlPreview`, `ringId`, `open`), replays on `arcward:flag-hub-ready`, navigates safely on `arcward:flag-hub-apply`, updates on `app.onRingSwap`, and guards `Shift+F` (leaving unshifted `KeyF` fly toggle intact).

## Verification & Measurements

- `pnpm -s biome check --write apps/web/src/flags/flag-hub.ts apps/web/src/flags/flag-hub.test.ts apps/web/src/flag-hub/`: `Checked 6 files in 7ms. No fixes applied.`
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions`
- `pnpm --filter @arcward/web typecheck`: PASS (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`)
- `pnpm --filter @arcward/web lint`: `Checked 255 files in 66ms. No fixes applied.` (`255/255` PASS)
- `pnpm --filter @arcward/web exec vitest run src/flags/flag-hub.test.ts src/flag-hub/boot.test.ts --reporter=verbose`: `Test Files  2 passed (2)`, `Tests  5 passed (5)` in `306ms`
- **Performance measurement:** `[web-flag-hub] buildFlagHubUrl: 0.0091 ms/call (raw=0.0091 ms, factor=1.00)` across 5 rounds x 40 iterations (well within `0.05 ms` real CPU / `0.5 ms` 10x CI budget).
- `pnpm --filter @arcward/web exec vitest run --project node --reporter=dot`: `Test Files  72 passed (72)`, `Tests  340 passed (340)` in `7.30s`
- `pnpm --filter @arcward/web build`: `built in 502ms`

## Next

- Held as Draft PR pending contract alignment verification against `@ui-craft`'s `ui-flag-hub` (`packages/ui/src/panels/flag-hub/types.ts`).
