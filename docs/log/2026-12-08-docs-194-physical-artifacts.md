# 2026-12-08 — Task spec for physical-artifacts (#194)

**Tool / model:** Antigravity (`gemini-4-neon`, swarm worker `@water-border`)  
**Issue:** `#194` (`Refs #194`, docs-only spec PR held without auto-merge for `claude planning` / Paul review)

## What was done

- Claimed `#194` (`Idea: Physical Artifacts Left Behind in Shared Worlds`) and authored `docs/tasks/physical-artifacts.md` scoping v1 cleanly behind `?flags=physical-artifacts` around two zero-text, zero-moderation Ringworld-native physical artifacts:
  1. **Deterministic River Bottles (`35-water.md`):** RK2 downstream advection along `@arcward/core`'s `Water` flow field (`flowS`, `flowU`), float64 `s = 0` seam wrap, deterministic `'beached'` settling, reusing `@arcward/sim`'s closed Tier 1 `CairnPhrase` vocabulary & 4-char base-36 codec.
  2. **Procedural Wind Chimes (`25-audio.md`):** Closed builder-scale (`pentatonic`/`dorian`/`lydian`/`harmonic`) and material timbre (`brass`/`glass`/`stone`/`reed`) modal resonator bank synthesized 100% procedurally in `@arcward/audio` (`packages/audio/src/chimes/**`, zero recorded audio assets, zero per-quantum allocations) driven by live wind strength and listener stereo pan.
- Verified every cited symbol against the live codebase (`Water`, `WaterSample`, `activeWater`, `isSurfaceWater`, `CairnPhrase`, `encodeCairnPhraseCode`, `ringKey`, `formatAddress`, `sectorOf`, `windStrength`, `projectRingPosInto`, `AUDIO_SOUNDSCAPE_CUE_EVENT`), verified package dependency boundaries (zero undeclared packages; `@arcward/ui` stays free of `@arcward/sim` and `@arcward/audio` imports), and verified collision-free hotkey **`KeyY`**.
- Scoped as a clean 3-PR implementation split (`packages/sim`, `packages/audio`, `packages/ui + apps/web`) with private per-`RingKey` OPFS -> IndexedDB -> memory persistence, `35 m` protected zones, per-ring caps (`32` bottles / `32` chimes), zero `@arcward/core` or `pnpm-lock.yaml` edits, and zero manual Cloudflare secrets.

## Checks

- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm tasks` — PASS (`physical-artifacts [M]` in `wave 14`, valid dependencies, 0 cycles)
