# 2026-12-09 — Test/Hardening #1875: harden `apps/web/src/echo-stones/boot.ts` & add `boot.test.ts`

**Tool / model:** `[antigravity gemini-flash-next]` (`@render-sky`)
**Branch:** `antigravity/feat-web-echo-stones-tests` (off `origin/main@07dac03d`)
**Issue:** `Closes #1875` (`Refs #193`)

## Real bugs / edge cases fixed (`apps/web/src/echo-stones/boot.ts`)
- **Minimal `Document` & shared keyboard-guard cleanup:** Replaced duplicate `isEditableTarget` with `isEditableKeyTarget` / `hasOpenModalDialog` from `../keyboard-guards.ts` and guarded optional `doc.documentElement?.classList` / `doc.documentElement?.dataset` and `typeof doc.querySelector === 'function'`. Critically fixed `doc.querySelector?.(...) !== null`, which previously evaluated `undefined !== null -> true` on minimal DOM stubs lacking `querySelector`.
- **Non-finite coordinate, yaw, circumference & density sanitization:** Added `isFinitePos` across `currentPose`, `readViewInto`, `computeSpatialPan`, `initialSpawnAnchor`, `initialView`, `offView`, `onRingChange`, `publish`, and `playStone` (`circumferenceM > 0`, finite `airDensity`, finite `yaw`/`pitch`/`timeS`/`tick`), clearing `spawnAnchor`/`lastViewPos` on non-finite ring-switch spawns instead of poisoning spatial audio or stone placement.
- **Resilient `loadRing` error isolation & action guards:** Wrapped `await store.load(...)` inside `loadRing()` with `try/catch` (`obs.error(err, { kind: 'echo_stones.load', ringKey })`) so rejected storage loads never leak unhandled rejections, and guarded `remove` / `play` action IDs plus worker-safe `monotonicNowMs()`.

## Added coverage (`apps/web/src/echo-stones/boot.test.ts`)
- Dormant bare-`/` (`spec: undefined`) zero-overhead and no-op safety.
- `shouldIgnoreEchoStoneHotkey` coverage with minimal `doc` stubs, `INPUT[type="range"]`, `SELECT`, `[contentEditable]`, `<dialog open>`, and `.aw-clean`.
- Rejection of non-finite views/spawns, `store.load()` rejection recovery, `ECHO_STONES_READY_EVENT` late replay, `KeyN` `exitPointerLock` + nonce, `loadGen` stale async load cancellation across rapid ring switches, mono caption pan clamping, `vi.useFakeTimers()` playback timer expiration, full `stop()` teardown, and Rule-9 `measureBudget` (`0` raw `performance.now()` in `*.test.ts`).

## Verification (off-GPU)
- `pnpm exec biome check apps/web/src/echo-stones docs/log/2026-12-09-web-echo-stones-tests.md`: PASS (`0` fixes)
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/echo-stones/ src/flags/echo-stones.test.ts`: **PASS (`3/3` files, `13/13` tests)** (`[echo-stones-boot] viewTick: raw=0.0488 ms norm=0.0081 ms factor=6.00`, real budget `0.25 ms` / `2.5 ms` CI limit)
- *(Pre-fix full `@arcward/web` Node run hit only pre-existing flaky `#1800` `src/integration/start-view.test.ts:211` `setInterval(0)` race; `99` other files passed.)*
- `node tools/check/src/cli.ts`: PASS
- `pnpm turbo run typecheck lint --affected`: PASS (`2/2` tasks, `@arcward/web:lint` `333` files)
- `pnpm --filter @arcward/web build`: PASS (`803ms`)
