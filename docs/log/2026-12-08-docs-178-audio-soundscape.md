# 2026-12-08 — Author `docs/tasks/audio-soundscape.md` task spec (Refs #178)

Tool/model: `antigravity gemini-4-neon` (`@water-border`)

## What I did

Read `#178`, `docs/tasks/audio-ambience.md`, `docs/tasks/README.md`, `docs/design/25-audio.md`, `docs/design/30-accessibility.md`, `packages/audio/AGENTS.md`, `packages/audio/src/**`, `packages/light/src/index.ts`, `packages/ui/src/index.ts`, and `apps/web/src/flags/audio-ambience.ts`, and authored `docs/tasks/audio-soundscape.md` (`milestone: M2`, `wave: 12`, `size: M`).

Key design decisions grounded in the codebase and design docs:

1. **Honors `docs/design/25-audio.md` on shadow edges by default:** `25-audio.md` states *"Huge things are mostly silent: the shadow edge sweeping over the land makes no sound at all, and that is eerie in the right way."* Rather than synthesizing an unapproved shadow-wall wind roar, the spec uses `@arcward/light`'s `lightAt` penumbra transitions to subtly quiet daytime warmth into nocturnal stillness, and explicitly records an audible thermal pressure-front gust under **Out of scope** (requiring Paul's design decision to change `25-audio.md`).
2. **Preserves Layer 5 package boundaries and zero `@arcward/core` churn:** `@arcward/audio` depends only on `@arcward/core`, `@arcward/transport`, and `@arcward/obs`. All world-space proximity (`±RingSpec.widthM / 2` rim distance/pan, `lightAt` daylight, altitude slab thickness, and enclosure scalars) are computed in `apps/web/src/flags/audio-soundscape.ts` and streamed via a lock-free seqlock buffer (with `postMessage` fallback).
3. **Zero-allocation DSP & fixed budgets:** Pre-allocated 4-channel Hadamard FDN cave reverb (`< 64 KB` per voice), fixed 4-slot procedural water-drip grain pool, rim-wall low-frequency shear (`55–180 Hz`), upper-slab thin-air hiss (`1.8–4.8 kHz`, fading to `0` at/above `airThicknessM` and in vacuum), `< 0.25 ms` per 128-frame stereo quantum at 48 kHz.
4. **Accessible directional captions (`30-accessibility.md`):** Pure hysteresis-debounced `SoundscapeCueEvent` tracker + `packages/ui/src/panels/audio-captions/` WCAG 2.2 AA overlay (`role="status"`, `aria-live="polite"`, `prefers-reduced-motion`, `< 0.2 ms` update, works even when audio is muted).
5. **Clean 2-PR split:** PR 1/2 (`packages/audio`) and PR 2/2 (`packages/ui` + `apps/web/src/flags/audio-soundscape.ts`), leaving `audio-skeleton` and `audio-ambience` untouched.

## Checks

- `node tools/check/src/cli.ts` — verified `task files` schema, frontmatter, `depends_on`, and section ordering pass cleanly.

## Left unfinished

- PR opened as Ready for `claude planning` / Paul review (**auto-merge NOT enabled** per `AGENTS.md` / coordinator guidance for new task specs).
- Four concrete bugs discovered in `packages/audio/src/**` during the audit were filed separately in `#820` and fixed in PR `#824`.
