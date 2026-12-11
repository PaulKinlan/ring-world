# Fix `main-red`: Regenerate `README.md` `flags:doc` Count (`267 -> 268`)

- **Date:** 2026-12-11
- **Tool / Model:** Antigravity (`@render-post`, `[antigravity auto]`)
- **Branch:** `antigravity/fix-main-red-flags-doc` (off `origin/main` `4f14fbf89`)

## Root Cause
Commit `20169448b` (`PR #5118`, `render-arch-telescope`) merged `arch-telescope` onto `origin/main` leaving `README.md`'s generated `flags-doc` header count at `267 flags` instead of `268 flags`, failing `@arcward/web:test:node` `src/skeleton/flags-doc.test.ts` on `origin/main` (`4f14fbf89`).

## Fix
Ran `pnpm --filter @arcward/web flags:doc` (updating the single generated count line in `README.md`: `267 -> 268 flags, 128 on by default`).

## Verification
- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/flags-doc.test.ts`: **4/4 PASS in 1.16 s**.
- `pnpm check` on final commit SHA: **PASS**.
