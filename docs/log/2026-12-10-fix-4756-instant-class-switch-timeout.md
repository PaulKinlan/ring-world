# 2026-12-10 — Fix Cold-Import `vi.waitFor` Timeout Flake in `instant-class-switch.browser.test.ts` (`Closes #4756`)

- **Agent:** `[antigravity auto]` (`render-terrain`)
- **Branch:** `antigravity/fix-4756-instant-class-switch-timeout`
- **Root Cause:** On the first `Digit5` (`bishop`) swap in test 1 (`apps/web/src/flags/instant-class-switch.browser.test.ts:156`), `flags/instant-class-switch.ts` dynamically imports `../instant-class-switch/swap.ts`, which in turn lazily calls `import('@arcward/worldgen')` (`swap.ts:33`) and constructs two `ringContext` ground samplers (`great` and `bishop`) in `fly` + `preserveView` mode. Test 1 waited with `vi.waitFor(..., { interval: 5 })` — omitting `timeout` and falling back to Vitest's `1,000 ms` default — whereas test 2 (lines 290 and 307) already used `{ timeout: 10_000, interval: 5 }`. Under concurrent browser/GPU load in `vitest.copy.config.ts`, the cold chained Vite module load exceeded `1,000 ms` and timed out at `waiting for bishop swap`.
- **Fix (2 files):**
  - `apps/web/src/flags/instant-class-switch.browser.test.ts`: defined shared `SWAP_WAIT = { timeout: 10_000, interval: 5 }` and `UI_WAIT = { timeout: 4_000, interval: 5 }` and applied them consistently to all swap and `select.value` `vi.waitFor` calls in both tests.
  - `docs/log/2026-12-10-fix-4756-instant-class-switch-timeout.md` (this log).

## Verification

- Off-GPU `pnpm check --browser=none`: PASS in `27 s` (`18/18` repo checks including `hud-z-ladder`, `@arcward/web` `lint` `968` files, `typecheck`, `build`, `test:node` `270/270` files / `1,536/1,536` tests).
- Full `[chromium-slot]` uncached `pnpm check` on `7ddcecf0b` (merged with `origin/main` `3041f3564`):
  - **`pnpm check passed on 7ddcecf0b in 45 s`**:
    - `18/18` repo checks (`2.9 s`)
    - `@arcward/web`: `lint` (`969` files), `typecheck`, `build`, `test:node` **`270/270` files / `1,536/1,536` tests**
    - `@arcward/web:test:browser` (`33.3 s`, uncached): `chromium-isolated` **`96/96` files / `255/255` tests** (`instant-class-switch.browser.test.ts` `2/2` in `2,938 ms`), `vitest.copy.config.ts` **`22/23` files / `72/74` tests** (`instant-class-switch.browser.test.ts` `2/2` in `4,099 ms`; existing `skeleton-shared.browser.test.ts` skip).
