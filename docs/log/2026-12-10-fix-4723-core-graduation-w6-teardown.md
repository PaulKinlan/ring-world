# 2026-12-10 — `fix-4723-core-graduation-w6-teardown` (`Closes #4723`)

- **Tool / Model:** Antigravity (`render-post`, `gemini-4-neon-high` -> `opus-5.5-high`)
- **Issue:** `#4723` (`found`, `bug`, `size-S`) — `main` teardown race from `apps/web/src/flags/core-graduation-w6.test.ts`
- **Branch:** `antigravity/fix-4723-core-graduation-w6-teardown` (off `origin/main` `e570e7c87`)

## What happened

While running `pnpm check` for `PR #4715` (`aurora-choir`, merged `origin/main` `ae7d4e2e2`),
`@arcward/web:test:node` failed with `3 failed | 265 passed (268)`:

- `src/controls-guide/controls-guide.test.ts`: `EnvironmentTeardownError: Cannot load '/src/controls-guide/bindings.ts' imported from .../controls-guide/boot.ts after the environment was torn down`
- `src/shared-edits/shared-edits.test.ts` and `src/shared-edits/shared-edits-hud.test.ts`: same error for `/src/shared-edits/client.ts` imported from `shared-edits/boot.ts`

Both call stacks start in `core-graduation-w6.test.ts`. Its third test called `apply()` on all 5 Wave 6
flags, which starts real lazy `import('../<feature>/boot.ts')` loads. It then called `stop()` and waited
only two `Promise.resolve()` microtasks. Under `nodeIsolate: false` and turbo's parallel load, those
Vite module loads could still be running when the worker tore down, and that broke other test files in
the same worker. When I ran `apps/web` node tests on their own, all 3 runs passed (`268/268`), so the
failure depends on timing and load.

## Fix

Only `core-graduation-w6.test.ts` calls `apply?.(` (I checked `core-graduation-w{2,3,4,5}.test.ts` and they
only make static assertions). The fix follows the existing pattern in `audio-flags-safety.test.ts` (`#4662`):

- Added `afterEach(async () => { await vi.dynamicImportSettled(); vi.unstubAllGlobals(); })`.
- Replaced the two `await Promise.resolve()` calls with `await vi.dynamicImportSettled()` before asserting
  zero fetches, so each flag's post-await `stopped` guard actually runs before the assertion. Also drain again in `finally`.

No assertions were weakened, and no tests were skipped or removed.

## Verification

- `biome check apps/web/src/flags/core-graduation-w6.test.ts`: clean.
- `vitest run --project node --repeats 10 src/flags/core-graduation-w6.test.ts src/controls-guide/controls-guide.test.ts src/shared-edits/shared-edits.test.ts src/shared-edits/shared-edits-hud.test.ts`: **`4/4` files, `25/25` tests PASS** (x10).
- Full `pnpm install --frozen-lockfile --prefer-offline && pnpm check` (uncached for `@arcward/web`): **`pnpm check passed on 6f5187901 in 41 s`**: `17/17` repo checks (`2.7 s`), `4/4` affected tasks (`@arcward/web:test:node` **`268/268` files / `1,527/1,527` tests**), `@arcward/web:test:browser` `chromium-isolated` **`94/94` / `243/243`** plus `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)`** in `29.4 s`.
