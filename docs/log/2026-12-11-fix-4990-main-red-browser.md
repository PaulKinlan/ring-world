# 2026-12-11 — Fix `main-red` `#4990` (`@arcward/web:test:browser` on `7d5d5f064`)

**Tool / Model:** `[antigravity auto]` (`@light`)
**Branch:** `antigravity/fix-4990-main-red-browser`
**Closes:** `#4990`

## Root causes

1. **`apps/web/src/ring-of-the-day/ring-of-the-day.browser.test.ts:245`** (introduced by `#4970` `7d5d5f064`):
   - Asserted `.toContain('outline: highlight')` on the `@media (forced-colors: active)` CSSOM rule, whereas Chrome `159` serializes `outline: 2px solid Highlight` as `outline: 2px solid highlight; outline-offset: 2px;`.
   - Fix: assert `.toMatch(/outline:\s*[^;]*highlight/)`, preserving strict forced-colors focus-outline verification across CSSOM shorthand orderings.
2. **`apps/web/src/first-light/boot.ts:292-308` + `apps/web/src/flags/app-sector-link-landing.ts:46-78`** (real app bug exposed when `#4969` `d2cbb1bec` enabled `first-light` and `app-sector-link-landing` by default, causing deterministic failure in `apps/web/src/flags/instant-class-switch.browser.test.ts:301`):
   - `first-light`'s `configureForRing()` checked `hasExplicitTime` (`address.t`) and `hasExplicitPlace` (`address.sector`), but omitted `hasExplicitLook` (`address.look`), so any bare-ring URL carrying an explicit `?look=0,40` had its camera pitch overwritten by arrival framing (`teleport`).
   - `app-sector-link-landing.ts` also lacked an `onRingChange` abort listener and stale-spec / fly-mode guard before sending `setRing`, risking a slow async feature search stomping a ring swap or `fly` transition.
   - Fix: preserve explicit `address.look` in `first-light/boot.ts` (with regression test in `first-light/first-light.test.ts`), and abort/skip stale `app-sector-link-landing` updates on `onRingChange`, `app.spec !== spec`, or `mode === 'fly'`.

## Verification

- Standalone `--repeats 3` on `ring-of-the-day.browser.test.ts` and `instant-class-switch.browser.test.ts` (`chromium-isolated`).
- Full uncached `pnpm check` recorded on PR comment.
