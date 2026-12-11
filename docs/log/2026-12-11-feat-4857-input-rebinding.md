# 2026-12-11 — Custom Key & Gamepad Rebinding Engine (`packages/input`, `Refs #4857` Slice 1)

- **Date:** 2026-12-11
- **Tool / Model:** Antigravity (`gemini-flash-next`, swarm role `player-controller`)
- **Issue:** `Refs #4857` (Slice 1 of custom key/gamepad rebinding, FOV, and color-blind accessibility)
- **Branch:** `antigravity/feat-4857-input-rebinding` (merged `origin/main` `36bc284b9`, incl. `#5001`)

## Summary of Changes

1. **`packages/input/src/rebind.ts` & `packages/input/src/index.ts`:**
   - Added strict binding validation & device metadata (`isValidAction`, `isValidBindingCode`, `classifyBindingDevice`, `bindingDeviceGroup`, `formatBindingCode`, `ACTION_BINDING_META`), guarding against virtual codes, out-of-range `Mouse`/`Pad` codes, malformed strings, and prototype-pollution keys.
   - Added immutable conflict resolution & editing primitives (`rebindAction` supporting `'replace-device'` | `'replace-all'` | `'add'` modes and `'swap'` | `'steal'` | `'allow'` | `'reject'` conflict policies, `findBindingConflicts`, `unbindActionCode`, `clearActionBindings`, `resetActionBindings`, `resetAllBindings`).
   - Added strict version-1 JSON persistence (`exportBindingsJson`, `importBindingsJson`, `serializeBindingsPayload`, `parseBindingsPayload`) with size & list-length caps.
   - Added `createBindingsController` integrating live with `InputHandle.setBindings()` (releasing any held keys cleanly and applying keyboard, mouse, and gamepad binding swaps immediately).
2. **`packages/input/src/rebind.test.ts`:**
   - Verified `ACTION_BINDING_META` coverage, validation/formatting, per-device rebind + swap/steal/allow/reject conflict policies, reset/unbind/preset transitions, malformed/polluted JSON rejection, and live `startInput()` keyboard + gamepad `InputSnapshot` transitions in Node.

## Verification

- `pnpm exec biome check --write packages/input/src/rebind.ts packages/input/src/rebind.test.ts packages/input/src/index.ts` -> PASS
- `pnpm --filter @arcward/input run typecheck` -> PASS
- `pnpm --filter @arcward/input exec vitest run --project node --repeats 5 src/rebind.test.ts src/bindings.test.ts` -> PASS (`2/2` files, `15/15` tests × 5 repeats in `150ms`)
- `pnpm check --browser=none` -> PASS in `15 s` (`0` cached, `7/7` tasks, `19/19` repo checks, `@arcward/input:lint` `16` files, `@arcward/web:lint` `1112` files, `@arcward/input:test:node` `5/5` files / `39/39` tests in `159ms`, `@arcward/web:test:node` `306/306` files / `1770/1770` tests in `9.73s`, `@arcward/web:build` PASS; also re-run on clean commit after merging `origin/main` `cc15b0e7c`).
- Full uncached `[chromium-slot]` `pnpm check` on `36f17e45c` (merged `origin/main` `aab73de3a`, incl. `PR #5001` `./orientation/index.ts`): `pnpm check passed on 36f17e45c in 38 s` (`0` cached; `19/19` repo checks `9.8 s`; `typecheck, lint, Node tests, and build (affected)` `7/7` tasks `22.4 s` — `@arcward/input:lint` `24` files, `@arcward/input:test:node` `8/8` files / `90/90` tests in `458ms`, `@arcward/web:lint` `1165` files, `@arcward/web:test:node` `316/316` files / `1841/1841` tests in `18.71s`; `@arcward/input:test:browser` `2/2` files / `70/70` tests in `2.09s`, `[input budget] 1000 events: 0.760 ms`, `gamepad poll 2 pads: 0.68 us`).
- Re-verified on latest `origin/main` (`36bc284b9`) + finalized log commit.
