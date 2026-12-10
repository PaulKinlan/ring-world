# 2026-12-10 — Core `@arcward/input` Capture, IME, rAF & Host Isolation Hardening (`packages/input/src/**`)

**Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
**Branch:** `antigravity/feat-input-capture-ime-raf-isolation`

## What I did

Hardened core bare-`/` input capture and binding helpers (`packages/input/src/{capture.ts,bindings.ts,gamepad.ts}`):

1. **`startInput` capture resilience (`packages/input/src/capture.ts`)**
   - Added legacy Safari/WebKit CJK IME `e.keyCode === 229` guard on `onKeyDown` alongside `e.isComposing`, plus non-empty string guard on `e.code`.
   - Isolated `onPublish` inside `safeCall` so a throwing publish hook (e.g. detached worker `postMessage`) never aborts `startInput()` before returning the handle (which previously leaked all attached listeners), nor skips `startKeyLook()`, `syncLooking()`, `emitStick()`, or `releaseAll()`.
   - Added nullish `target` validation (`TypeError`), SSR/detached-document `window` fallback, non-function guards on `onPublish`/`onLookingChange`/`onTouchStick`, and `typeof p?.then === 'function'` guards on `requestPointerLock()` primary & fallback promises.
   - Isolated `requestAnimationFrame` / `cancelAnimationFrame` (`scheduleFrame` / `cancelFrame`), `doc.querySelector` (`hasOpenDialog`), `el.getAttribute` (`isEditable`), `e.composedPath` (`eventTarget`), `target.contains` (`targetContains`), and `target.getBoundingClientRect` (`onTouchDown`) against missing or throwing host DOM APIs; deduplicated `setPointerCapture` in `onDragMove` via `capture()`.
   - Bounded `pads.length` and `buttons.length` to `32` (`padCount`) in `pollGamepads()` and `anyPad()` with `try/catch` around torn-down `Gamepad` proxy reads so malformed/infinite-length `ArrayLike` returns cannot hang or crash.
2. **Binding & code integer safety (`packages/input/src/{bindings.ts,gamepad.ts}`)**
   - Tightened `mouseCode()` and `padCode()` to require `Number.isSafeInteger(button)` (rejecting unsafe huge floats like `1e20`).
   - Rejected arrays in `compileBindings()` (`!Array.isArray(b)`) and used `Object.hasOwn(VIRTUAL_CODES, action)` for own-property lookup.
3. **Regression tests (`packages/input/src/capture.test.ts`)**
   - Added unit regression coverage for null `target`, legacy `keyCode === 229` IME guard, throwing `onPublish`/`requestAnimationFrame`/`cancelAnimationFrame`/`querySelector`/`composedPath`/`getAttribute`/`getBoundingClientRect`, non-function listeners, and infinite-length `Gamepad` array bounds.

## Verification

- `pnpm exec biome check packages/input/src/`: **11 files, 0 issues**
- `pnpm exec tsc -p packages/input/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/input exec vitest run --project node`: **4/4 files, 34/34 PASS (`193 ms`)**
- `pnpm --filter @arcward/input exec vitest run --project chromium-isolated`: **2/2 files, 70/70 PASS (`1.94 s`; `1,000 events = 0.710 ms`, `1,000 touch = 0.810 ms`, `gamepad poll 2 pads = 0.54 us`)**
