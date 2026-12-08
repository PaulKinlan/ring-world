# 2026-12-08 — Task spec `docs/tasks/audio-ambience.md`

- **Tool / model:** Antigravity (`auto`), swarm worker `render-sky`
- **Branch / base:** `antigravity/docs-audio-ambience` off clean green `f17123d`

## What I did

- Read `docs/design/25-audio.md`, `docs/tasks/README.md`, `docs/tasks/audio-skeleton.md`,
  `packages/audio/AGENTS.md`, `packages/audio/src/{index,start,wind-params}.ts`,
  `packages/audio/src/worklet/{protocol,wind,wind-voice}.ts`, and `tools/check/src/tasks.ts`.
- Authored `docs/tasks/audio-ambience.md` (`milestone: M2`, `wave: 8`, `size: S`, behind
  `?flags=audio-ambience`) specifying a zero-allocation `AudioWorklet` ambience bed inside
  `packages/audio/src/ambience/**` covering:
  - Multi-band procedural wind scaled by altitude, thin-air density fade to silence in
    vacuum / above `airThicknessM`, motion speed, and deterministic per-ring seed.
  - Smooth shelter and underwater submersion low-pass attenuation.
  - Constant-power stereo-panned water proximity synthesis (shore lap to rushing flow)
    with `mono` downmix and separate `windGain` / `waterGain` / master trims.
  - Lock-free seqlock `SharedArrayBuffer` transport (with `postMessage` fallback when not
    cross-origin isolated), requiring zero `@arcward/core` contract changes.
- Kept shadow edges explicitly silent per `docs/design/25-audio.md` ("Huge things are
  mostly silent: the shadow edge sweeping over the land makes no sound at all"), noting
  the contrast with exploratory idea `#178`.
- Aligned with the recommended provisional defaults of open choices **A2(a)** (in-worklet
  stereo panning) and **A3** (synthesised beds, no recorded downloads) in `25-audio.md`.

## Verification

- `node tools/check/src/cli.ts` — passed (`layers, imports, determinism, task files, wgsl`)
- `pnpm tasks` — verified `audio-ambience` parses cleanly in wave 8.

## Left unfinished

- Implementation inside `packages/audio/src/ambience/**` and
  `apps/web/src/flags/audio-ambience.ts` (to be tracked in a follow-up GitHub issue +
  flagged PR staged separately once `main-red` `#491` clears).
