# 2026-12-09 Defensive hardening across address and input

Agent: `[antigravity gemini-flash-next]` (`ui-craft` worker)
Branch: `antigravity/fix-address-input-guards`

## What changed

### `@arcward/address`
- `packages/address/src/address.ts`:
  - Bounded `parseAddress` raw input length (`<= 8192` chars), rejected C0/DEL control characters cleanly via `hasControlChars`, bounded query `flags` splitting (`<= 512` scanned tokens, `<= 128` normalized unique flags), and enforced `MAX_TOKEN_LENGTH = 64` on flags, `gen`, and `class`/`star` tokens.
  - Guarded `formatAddress` when `normaliseRingName(a.ring) === ''`, throwing `RangeError` rather than emitting an invalid `/r/` route.
- `packages/address/src/names.ts`:
  - Guarded non-function `rand` in `unitRand` (`randomRingName`).
- `packages/address/src/feature-names.ts`:
  - Guarded `typeof kind === 'string'` before `Object.hasOwn(KIND_FORMS, kind)` lookup in `featureName`.
- `packages/address/src/address.edge.test.ts`:
  - Added regression assertions for NUL/CRLF control characters, oversized URLs, bounded flag/token lengths, empty normalized `formatAddress` ring names, and non-function/non-string inputs.

### `@arcward/input`
- `packages/input/src/bindings.ts`:
  - Guarded non-integer/negative `mouseCode` buttons (returning `''`) and null/malformed `Bindings` objects/entries in `compileBindings`.
- `packages/input/src/gamepad.ts`:
  - Guarded non-integer/negative/non-finite `padCode` buttons (returning `''`).
- `packages/input/src/capture.ts`:
  - Generalized `isEditable` (supporting Shadow DOM `composedPath()[0]`, duck-typed elements, `contenteditable` attribute, and ARIA `textbox`/`searchbox`/`combobox` roles).
  - Updated `hasOpenDialog()` to detect both `dialog[open]` and `[aria-modal="true"]` safely even on stub documents without `querySelector`.
  - Ignored IME composition keydown events (`e.isComposing`), added `stopped` guards across event handlers, cleared held keys / active drag / active touch when a modal opens without `window.blur`, and avoided `ReferenceError: Node is not defined` on non-DOM test environments.
  - Isolated throwing `onLookingChange`/`onTouchStick` subscribers and individual teardown calls inside `stop()`.
- `packages/input/src/bindings.test.ts`, `packages/input/src/gamepad.test.ts`, `packages/input/src/capture.test.ts`:
  - Added pure-Node unit tests covering all new defensive guards and teardown isolation.

## Verification
- `pnpm --filter @arcward/address lint && pnpm --filter @arcward/address typecheck`: PASS (`14` files, `0` warnings)
- `pnpm --filter @arcward/input lint && pnpm --filter @arcward/input typecheck`: PASS (`14` files, `0` warnings)
- `pnpm --filter @arcward/address test`: PASS (`5/5` files, `93/93` tests)
- `pnpm --filter @arcward/input exec vitest run --project node`: PASS (`4/4` files, `28/28` tests)
- `pnpm --filter @arcward/web build`: PASS
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
