# 2026-12-10 — Flag Graduation Wave 5: Core Persistence, Chord Drive, Crash Replay & Shared-World (/w/) Sync/Presence Defaults

- **Author:** `[antigravity gemini-4-neon-high]` (`player-controller`)
- **Branch:** `antigravity/feat-core-exploration-graduation-w5`
- **Decision:** `docs/decisions/2026-12-09-graduate-flags-to-core-with-options.md`

## Summary

Graduates 5 mature, cold-boot-safe, `apply()`-only persistence, sub-orbital travel, replay, and `/w/` shared-world flags to default-on core via `FeatureFlag.defaultEnabled: true`, while skipping `configure()`-based flags (`terminator-weather`, `echo-stones`), render-pass flags (`weather-precip`), flags that mount visible fixed bare-`/` pills or auto-open panels (`fast-travel`, `soaring-hud`, `scenic-tour`, `audio-compass`, `offline-cache`, `boost-router`, `spin-horizon`, `flight-deck`, `rim-scanner`), and flags with explicit off-by-default test locks (`boost-overdrive`), preserving zero layout/mobile `844x390` thumb-zone overlap and zero network traffic on bare `/r/`:

- `apps/web/src/flags/app-atlas-store.ts` (`app-atlas-store`, `defaultEnabled: true`, lazy `import('../atlas-store/boot.ts')`, persists each ring atlas locally in IndexedDB between visits, zero DOM)
- `apps/web/src/flags/chord-drive.ts` (`chord-drive`, `defaultEnabled: true`, lazy `import('../chord-drive/boot.ts')`, Tier 4 Sub-Orbital Pulse / Ballistic Chord Drive above the air slab via `KeyG`/`KeyH`, zero DOM on boot)
- `apps/web/src/flags/crash-replay.ts` (`crash-replay`, `defaultEnabled: true`, lazy `import('../crash-replay/boot.ts')`, deterministic 30 s quantized input-ring crash replay capture via `Shift+Alt+R`, zero DOM / zero storage writes unless triggered)
- `apps/web/src/flags/live-presence.ts` (`live-presence`, `defaultEnabled: true`, lazy `import('../live-presence/boot.ts')`, Phase-2 `/w/<ring>` live presence with `'stealth'` default; `pillVisible = sharedMode` so pill stays hidden and zero network runs on `/r/`)
- `apps/web/src/flags/shared-world-sync.ts` (`shared-world-sync`, `defaultEnabled: true`, lazy `import('../shared-world/boot.ts')`, Phase-1 `/w/<ring>` async sync for Cairns, Echo-Stones, World Markings & Craft Ghosts; zero DOM & 100% silent on `/r/`)
- `apps/web/src/flags/core-graduation-w5.test.ts`: deterministic unit regression tests verifying `defaultEnabled === true`, `configure === undefined`, `typeof apply === 'function'`, lazy dynamic `import()` with zero eager heavy-package value imports, `SKELETON_DEFAULT_FLAGS` exclusion, bare-boot `flagsOn([], allFlags())` activation, and independent `no-<name>` / `-<name>` opt-outs.
- `README.md`: regenerated via `pnpm --filter @arcward/web run flags:doc` (`248 flags, 46 on by default`).

## Verification

### Off-GPU Pre-Flight
- `pnpm --filter @arcward/web typecheck` (`tsconfig.json` + `tsconfig.node.json`): **PASS**
- `pnpm --filter @arcward/web lint` (`biome check .`): **`947` files clean, `0` fixes**
- `pnpm --filter @arcward/web exec vitest run --project node src/flags/core-graduation-w5.test.ts --repeats 10`: **`2/2` passed (`9 ms`)**
- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/bundle-diet.test.ts src/skeleton/flags-doc.test.ts`: **`2/2` files (`7/7` tests) passed**
- `pnpm check --browser=none`: **PASS in `14 s`** (`17/17` repo checks in `2.7 s`; `@arcward/web` `lint`, `typecheck`, `build` `2280` modules, `test:node` **`263/263` files / `1500/1500` tests**)
- Hygiene & `#8544` IP audit: `0` external IP terms, `0` `packages/core` / `packages/render` / `packages/ui` / `packages/sim` / `pnpm-lock.yaml` edits.

### Full `pnpm check` (GPU-Lock Pending)
- Queued in `[gpu-lock QUEUE]` for full `pnpm check` (including WebGPU Chromium browser suites: `mobile/integration`, `bare-launchers`, `skeleton-defaults`, `a11y`).
