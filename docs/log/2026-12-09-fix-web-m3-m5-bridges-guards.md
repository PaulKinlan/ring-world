# M3–M5 Web Coordinators, Render Bridges, Audio & Stores Guards

Date: 2026-12-09
Agent: `[antigravity hydrogen-l-tf-high]`
Branch: `antigravity/fix-web-m3-m5-bridges-guards`

## Scope

Hardened runtime, telemetry, hotkey, and teardown paths inside owned files:

- `apps/web/src/ecology/{boot,render-bridge,boot.test,render-bridge.test}.ts`
- `apps/web/src/lore-decoder/{boot,store,render-bridge,boot.test}.ts`
- `apps/web/src/transit/{audio,boot,contract,render-bridge,audio.test,transit.test}.ts`
- `apps/web/src/world-markings/{boot,store,render-bridge,render-bridge.test,store.test}.ts`

## What Changed

1. **Render-worker MessagePort bridges (`ecology`, `lore-decoder`, `transit`, `world-markings`):**
   - Rejected array payloads (`Array.isArray(...)`) in port handoff guards and message handlers (`setState` / `setRide` / `setMarkings` / `clear`), plus verified `ringKey` type before handling `'clear'`.
   - Normalized `-0` in `ecology/render-bridge.ts` (`finiteNonNeg`, `finiteAngleDeg`), deduplicated duplicate `bindPort(port)` attachments in `ecology` & `transit`, wrapped `removeEventListener` / `port.start()` in `try/catch`, guarded `onRing`/`onPasses` with `safeRingKey` and `Array.isArray(passes)`.
2. **Hotkey, Shadow DOM, IME, and modal isolation (`boot.ts`):**
   - Added `e.isComposing` and Shadow DOM `composedPath()[0]` editable-target checks plus `[aria-modal="true"]:not([hidden])` modal blocking (preserving own `dialog.aw-transit-dialog[open]` toggle in `transit`) across `shouldIgnoreEcologyHotkey`, `shouldIgnoreLoreHotkey`, `shouldIgnoreTransitHotkey`, and `shouldIgnoreMarkingsHotkey`.
   - Avoided adding new `.aw-ui[hidden]` rules or `pointermove` `querySelector` calls, and preserved existing `.aw-ui[hidden]` behavior where already present (`ecology`, `lore-decoder`).
   - Replaced bare `instanceof HTMLStyleElement` in `ecology/boot.ts`, wrapped `matchMedia` / `readCurrentView` / `readLiveView` / `dispatchEvent` in safe fallbacks, guarded `-0` temperature and non-finite HUD metrics, and hardened idempotent `stop()` teardown across all 4 boots.
3. **Transit contracts, audio & private persistence stores:**
   - Guarded `clampNum` (`NaN`/`-0` -> `lo` / `0`), `formatStationName` (`circumferenceM <= 0`, non-finite / `-0` station coords), `computeTransitDirection`, `resolveEffectiveSegmentStates`, `worstSegmentState`, and `shadowBandCountForSpec` in `transit/contract.ts`.
   - Guarded `transit/audio.ts` post-`stop()` no-ops, non-finite velocity/altitude inputs, `-0` density/volume, throwing `createAudioHandle` / `createAudioContext`, and `stop()` cleanup.
   - Guarded non-string `ringKey` and array records in `lore-decoder/store.ts` and `world-markings/store.ts`.
4. **Tests:**
   - Added Node Vitest regression tests across all 7 updated `*.test.ts` files (`0` raw `performance.now()`).

## Verification

- `pnpm biome check --write` on touched directories + `pnpm --filter @arcward/web lint` (`373` files, `0` warnings): PASS
- `pnpm --filter @arcward/web typecheck` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`): PASS
- `pnpm --filter @arcward/web exec vitest run --project node`: `122/122` files, `587/587` tests PASS (`6.98s`)
- `pnpm --filter @arcward/web build`: PASS (`714ms`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
