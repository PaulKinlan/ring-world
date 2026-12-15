# 2026-12-15 — Fix #6608: Route all 36 `AudioWorklet.addModule` sinks through Trusted Types (Refs #5374)

- **Role:** `[antigravity light]`
- **Issue:** #6608 (Refs #5374, #5918)
- **Branch:** `antigravity/fix-audio-trusted-types` (from `origin/main@50746f1ac`)

## Summary of Changes

1. **Shared Trusted Types guard (`packages/audio/src/trusted-worklet.ts`, re-exported via `packages/audio/src/lifecycle.ts`):**
   - Added `addTrustedAudioWorkletModule`, `toTrustedAudioWorkletUrl`, and `validateAudioWorkletUrl`.
   - Reuses the shared `'arcward'` `TrustedTypePolicy` stored on `globalThis[Symbol.for('__arcwardTrustedTypesPolicy')]` by `apps/web/src/skeleton/trusted-types.ts` (matching `trusted-types arcward default` in `apps/collector/src/headers.ts:100` with zero policy-name collision), or lazily creates/caches a compatible `'arcward'` policy (supporting both `createScriptURL` and Speculation Rules `createScript`) when running standalone in workbenches or `@arcward/audio` browser tests.
   - Strictly validates same-origin `/assets/<file>` URLs in production (plus `/src/<file>` and `/@fs/<file>` ONLY when `isDev` is true); rejects cross-origin, protocol-relative, `javascript:`, `data:`, `blob:`, `file:`, credentials, hashes, control chars, backslashes, query strings on prod `/assets/`, `/sw.js` as a worklet, and encoded traversal (`%2e`, `%2f`, `%5c`).
   - Safe zero-op passthrough on Safari, Firefox, and Node tests where `globalThis.trustedTypes` is absent (while still rejecting empty / `javascript:` / `data:` strings).
2. **Migrated all 36 `audioWorklet.addModule(...)` call sites in `packages/audio/src/**`:**
   - Replaced every raw `.audioWorklet.addModule(...)` across `start.ts`, `*/start.ts`, and `*/player.ts` with `addTrustedAudioWorkletModule(...)`.
   - Imported via `../lifecycle.ts` in `packages/audio/src/echo-stones/player.ts` so it stays at `993` LOC (frozen cap `993`).
3. **Vite dev `/@fs/` interoperability in `apps/web/src/skeleton/trusted-types.ts`:**
   - Allowed `/@fs/<path>` strictly under `isDev === true` (never in production) so `apps/web`'s shared `'arcward'` policy accepts Vite dev/Vitest `@arcward/audio` worklet URLs in `pnpm dev` and `apps/web` browser tests.
4. **Tests:**
   - Added `packages/audio/src/trusted-worklet.test.ts` (unit coverage for valid prod/dev URLs, negative cases, shared `GLOBAL_POLICY_SYM` reuse, passthrough without `trustedTypes`, sync-throw rejection, and a source scan asserting `0` raw `audioWorklet.addModule(` outside `trusted-worklet.ts` and `36` `addTrustedAudioWorkletModule(` call sites).
   - Updated `apps/web/src/audio/worklet-dist.test.ts` to assert all `36` loaders use `addTrustedAudioWorkletModule(` alongside `?worker&url` and `0` raw `audioWorklet.addModule(`.
   - Updated `apps/web/src/skeleton/trusted-types.test.ts` to verify `/@fs/` is allowed only when `isDev: true` and rejected when `isDev: false`.
   - Replaced fixed wall-clock `sleep(350)` / `sleep(450)` waits in `packages/audio/src/ambience/start.browser.test.ts` with bounded `pollStats` polling (up to `2000 ms`, keeping all assertions intact) to eliminate a CPU-contention race where `waterLevel` reached `0.127` at `350 ms` under parallel browser check load.

## Notes
- `@arcward/audio` has `15` `*.browser.test.ts` files (including `all-worklets.browser.test.ts` exercising 23 worklets in real Chromium where native `window.trustedTypes` is active), so Stage 2 will run full `pnpm check --strict` under `[chromium-slot]`.
- Promoting `TRUSTED_TYPES_REPORT_ONLY` to enforced CSP in `apps/collector/src/headers.ts` remains a dedicated follow-up after confirming zero post-gesture `/_/reports` violations.
