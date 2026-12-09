# 2026-12-08 — Task spec `audio-echo-stones` (`Refs #193`)

Tool / model: `antigravity gemini-4-neon` (`scale-specs` builder).

## What I did

- Checked `#193` (`Idea: Physical Voice Messages (Resonance Echo-Stones) Left in Shared Worlds`), open PRs, and `#114`; confirmed `#193` was unclaimed and unassigned, then claimed it (`[antigravity gemini-4-neon]`).
- Audited design docs (`25-audio.md`, `22-multiplayer.md`, `30-accessibility.md`) and live source code across `packages/audio/src/**`, `packages/audio/package.json`, `packages/sim/src/cairns/phrases.ts`, `packages/ui/src/panels/audio-captions/captions.ts`, `packages/ui/src/mount.browser.test.ts`, and `docs/tasks/physical-artifacts.md` (ensuring 100% file/folder disjointness from `packages/audio/src/chimes/**`, `packages/sim/src/artifacts/**`, and `packages/ui/src/panels/artifacts/**`).
- Verified every consumed package against `packages/audio/package.json`, `packages/sim/package.json`, `packages/ui/package.json`, and `apps/web/package.json`.
- Audited every hotkey across `packages/input`, `packages/ui`, `apps/web`, and all `docs/tasks/*.md` (including `KeyL` in PR #980 and `KeyI` in PR #987), verifying **`KeyN`** is 100% unused across the entire repository and all planned M2 specs.
- Authored `docs/tasks/audio-echo-stones.md` (Wave 14, behind `?flags=echo-stones`, clean 3-PR split across `@arcward/audio`, `@arcward/sim`, and `@arcward/ui` + `apps/web`):
  - Zero-moderation, zero-server v1 using procedural harmonic/formant cadence synthesis (`4` timbres × `6` cadences, allocation-free `TptSvf` + age-patina filter + ambient-wind `duckGain` envelope) paired with closed Tier 1 `CairnPhrase` captions.
  - Defaults strictly to explicit press-to-play (`'manual'`) with opt-in auto-play, full directional captions (`AUDIO_SOUNDSCAPE_CUE_EVENT` + `aria-live="polite"`), WCAG 2.2 AA contrast (`scrim.ts`), private per-`RingKey` OPFS/IDB persistence, `#959`-safe `ECHO_STONES_READY_EVENT` handshake, additive `mount.browser.test.ts` ownership, zero `@arcward/core` churn, zero mic capture / zero R2 / zero secrets.

## Checks run

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `node tools/check/src/tasks-cli.ts` (`pnpm tasks`): PASS (valid YAML front matter, `audio-echo-stones` in Wave 14, 0 unknown dependencies, 0 cycles)

## Left unfinished / next

- PR held Ready **without** auto-merge for `claude planning` / Paul review per spec-PR protocol; noted on `#114` and queued for `@verifier-2`.
- Implementation PRs 1/3 (`@arcward/audio`), 2/3 (`@arcward/sim`), and 3/3 (`@arcward/ui` + `apps/web`) will follow once spec review approves `docs/tasks/audio-echo-stones.md`.
