# 2026-12-09 — Add Unified Audio Director & Spatial AcousticCue Bus (`@arcward/audio`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-audio-director-bus`
- **Scope (`packages/audio/src/bus/**` + generated `packages/audio/src/index.ts` + log; zero `packages/core` or lockfile edits):**
  - `packages/audio/src/bus/types.ts` — closed `AUDIO_BUS_CATEGORIES` (`9` mix buses), closed `ACOUSTIC_CUE_KINDS` (`11` spatial cue kinds), limiter defaults, and mix/ducking/cue contracts.
  - `packages/audio/src/bus/cues.ts` — pure-CPU bounded `AcousticCueBus` feeding both WCAG 2.2 AA directional captions and WebMCP/Remote MCP agent "hearing", with caption sanitization, bearing normalization, TTL expiry, intensity sorting, and throwing-listener isolation.
  - `packages/audio/src/bus/director.ts` — process-wide shared `AudioContext` singleton (`acquireSharedAudioContext`, `resumeSharedAudioContext`, `getSharedAudioDirector`, `resetSharedAudioDirector`) eliminating WebKit/Safari's ~6-context cap across 14 engines, plus `AudioDirector` wiring per-category `GainNode`s -> composable `min()` sidechain duckers (`duck`/`unduck` with auto-release `holdMs`) -> accessibility mono fold-down -> master `DynamicsCompressorNode` limiter -> master gain -> `destination`.
  - `packages/audio/src/bus/public.ts` + generated `packages/audio/src/index.ts` (`gen-exports`) + `packages/audio/src/workbench.test.ts` (added `'bus'` to `NON_ENGINE_DIRS`).
  - `packages/audio/src/bus/bus.test.ts` — Node Vitest suite covering singleton reuse/recreation, full graph wiring, mono fold-down, overlapping sidechain ducking + timer cleanup, cue validation/expiry/isolation, and Rule-9 CPU budget.

## Verification

- `pnpm exec biome check packages/audio/src/bus packages/audio/src/index.ts packages/audio/src/workbench.test.ts` (`7` files, `0` issues): **PASS**
- `pnpm --filter @arcward/audio exec tsc -p tsconfig.json --noEmit`: **PASS**
- `node tools/check/src/cli.ts` (all 13 repo checks incl. `exports`, `layers`): **PASS**
- `pnpm --filter @arcward/audio exec vitest run --project node src/bus/bus.test.ts src/workbench.test.ts`: **2/2 files, 10/10 tests PASS** (`1,000 AcousticCue emissions = 0.324 ms` vs `1 ms` real budget).
