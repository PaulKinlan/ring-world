# Ambient Environmental Stem Mixer (`?flags=ambient-mixer`, `Refs #2330`)

- **Tool / Model:** Antigravity (`render-taa` swarm worker)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-2330-ambient-mixer`
- **Base `origin/main`:** `d3fb9b0ec`

## 1. Summary

- **`apps/web/src/ambient-mixer/model.ts`**:
  - Models the 5 environmental stems (`Wind`, `Water`, `Fauna`, `Chimes`, `Glider`) with independent gains `[0, 1]`, `Solo`, `Mute`, `Master` scaling, and `Reset` defaults.
  - Enforces Solo/Mute precedence (`computeEffectiveLayerGains`), global mute override, and `@arcward/ui` `ambienceGain`/`effectsGain` bus synchronization (`evaluateAmbientMixer`).
  - Uses `@arcward/core` (`normalisePos`) and `@arcward/detmath` (`clamp`, `dsin`, `dcos`, `floorMod`) with `ts0 = 1e308`, `NaN`/`Infinity`, `-0 -> +0`, degenerate `RingSpec`, and prototype-pollution (`__proto__`/`Object.hasOwn`) + `localStorage` `try/catch` (`arcward.ambient-mixer.v1`) hardening.
- **`apps/web/src/ambient-mixer/ui.ts`**:
  - Pure DOM + `createElementNS` 5-bar SVG live stem meter (`0` `innerHTML`, `0` `!important`, `0` `.aw-ui[hidden]`).
  - All 5 Clean View selectors, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, discrete `role="status"` `aria-live="polite"`, refcounted `<style id="aw-ambient-mixer-style">`, and full `destroy()`.
- **`apps/web/src/ambient-mixer/boot.ts` & `apps/web/src/flags/ambient-mixer.ts`**:
  - Opt-in lazy `FeatureFlag` (`?flags=ambient-mixer`, zero bytes on bare `/`).
  - Collision-free capture-phase `Alt+Shift+]` (`BracketRight`) + scoped `Escape` IME `229`/editable/modal/Clean View guards.
  - Broadcasts `'arcward:ambient-mixer'` `CustomEvent`, syncs `AUDIO_MUTE_CHANGE_EVENT` / `AUDIO_A11Y_CHANGE_EVENT`, gates optional harmonic WebAudio `Monitor` strictly behind explicit click (with partial-init `ctx.close()` cleanup), pauses rAF on `visibilitychange`, and cleans up all DOM/styles/listeners on `stop()`.
- **`README.md`**: Regenerated via `pnpm --filter @arcward/web flags:doc` (`243 flags, 31 on by default` after merging `#4655`, adding `ambient-mixer`). Will re-run during `[gpu-lock]` pass after upstream merges if needed.

## 2. Verification (Off-GPU)

- `pnpm exec biome check` (`913` files in `@arcward/web`): PASS (`0` fixes).
- `pnpm --filter @arcward/web run typecheck`: PASS (`0` errors).
- `pnpm --filter @arcward/web exec vitest run --project node --repeats 10 src/ambient-mixer/ambient-mixer.test.ts`: `1/1` (`4/4` x `10` repeats) PASS in `512ms`.
- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/bundle-diet.test.ts src/skeleton/flags-doc.test.ts`: `2/2` (`7/7`) PASS in `1.54s`.
- `pnpm --filter @arcward/web run test:node`: `253 passed (253)` files, `1464 passed (1464)` tests PASS.
- `node --experimental-strip-types tools/check/src/cli.ts`: all 17 repo checks PASS.
- `pnpm --filter @arcward/web run build`: Vite production build PASS (`2.57s`).
- `[gpu-lock]` full `pnpm check` queued.
