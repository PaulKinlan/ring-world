# 2026-12-10 — `@arcward/input` Subnormal Stick Math, Negative-Epoch Wheel Decay, Mid-Gesture Modal & Prototype Guards

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/fix-input-stick-wheel-dialog-guards`
- **Scope:** `packages/input/src/{gamepad.ts,wheel.ts,bindings.ts,capture.ts,gamepad.test.ts,wheel.test.ts,bindings.test.ts,capture.test.ts}`

## What changed

1. **Subnormal stick overflow/`NaN` fix & `-0` normalization (`packages/input/src/gamepad.ts`):**
   - Guarded `shapeStick` against nullish `out` targets.
   - Divided by magnitude `m` first (`(x / m) * mag`, `(y / m) * mag`) instead of multiplying by `(t ** exponent) / m`, preventing `Infinity` overflow and `0 * Infinity = NaN` on subnormal stick vectors with fractional exponents (`exponent < 1`), and normalized `-0` to `+0`.
2. **Negative-timestamp decay & `-0` normalization (`packages/input/src/wheel.ts`):**
   - Replaced the `lastMs = -1` sentinel with `Number.NaN` so `createWheelLimiter` properly decays leaky-bucket headroom across valid negative timestamps (`timeMs < 0`) while keeping out-of-order earlier timestamps monotonic, and normalized zero output to `+0`.
3. **Prototype-safe bindings compilation (`packages/input/src/bindings.ts`):**
   - Checked `Object.hasOwn(src, action)` in `compileBindings` so inherited prototype properties cannot leak into compiled action maps.
4. **Mid-gesture modal cancellation & startup/virtual-action guards (`packages/input/src/capture.ts`):**
   - Cancelled active mouse/pen drag-look (`clearDrag`) in `onDragMove` and released active touch move/look pointers (`endLeft`/`endRight`) in `onTouchMove` whenever a modal dialog (`dialog[open]` / `[aria-modal="true"]`) opens mid-gesture even without a `keydown`.
   - Guarded `setVirtualAction` with `Object.hasOwn(VIRTUAL_CODES, action)` so prototype keys (`toString`, `constructor`) cannot be forwarded into `press`/`release`.
   - Guarded `startInput` against null/non-buffer `buffer` (`RangeError`), nullish `opts`, and missing `win.navigator`.

## Verification & measurements

- `./node_modules/.bin/biome check packages/input/src/` — `11` files, `0` errors
- `./node_modules/.bin/tsc -p packages/input/tsconfig.json --noEmit` — `0` errors
- `node tools/check/src/cli.ts` — `17/17` repo checks PASS
- `./node_modules/.bin/vitest run --root packages/input --project node` — `4/4` files, `33/33 PASS` (`161 ms`)
- `./node_modules/.bin/vitest run --root packages/input --project chromium-isolated` — `2/2` files, `70/70 PASS` (`2.11 s`; `1,000 touch pointermove: 0.875 ms`, `1,000 input events: 0.690 ms`, `gamepad poll 2 pads: 0.54 us`)
