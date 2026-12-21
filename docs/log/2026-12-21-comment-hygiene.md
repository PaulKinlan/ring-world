# Comment hygiene: stop comments excusing workarounds

Claude (project thread "Stop code comments justifying workarounds"), 2026-12-21.

## What I did

- Scanned comments in all `.ts` under `apps/`, `packages/`, `tools/` for wording that excuses a
  shortcut or a weaker test. Findings and the decision: `docs/decisions/2026-12-21-comments-say-what-the-code-does.md`.
- Added `AGENTS.md` "Comments say what the code does" and one sentence to rule 9.
- Added `tools/check/src/comment-hygiene.ts` (+ test, + per-file allowlist of 31 files) and
  wired it into `pnpm check`. Added `tools/check/src/software-timing-limits.ts` (+ test): no timing limit picked by a software-adapter flag.
- `apps/web/src/integration/start-view-search.ts`: removed the #5497 workaround. `baseHeightAt`
  now dispatches to the ring's generator, so both branches were already the same function.
- `packages/render/src/terrain/pass.ts`: `setJobPool` is the real wiring now (#148 closed);
  comment says so.
- 31 render browser tests: one cap on every adapter. `builders-gate`, `orbital-relays` and
  `rim-launch-plumes` measured encode plus waiting for the GPU; they now measure encode and
  submit, then wait once outside the timer. `rim-lightning` and `rim-aurora` caps set to 2.5 ms
  (10x the stated 0.25 ms; they were 20x). `endcap-veil`, `arch-earthshine` measure a whole
  renderer frame, so they use the 0.5 ms frame budget, cap 5 ms (they cited the pass's 0.05 ms).
- `cloud-virga` and `iceberg-drift` Node pack tests: caps 1.5 ms and 0.5 ms (were 10 ms).
- Removed "SwiftShader cap = 25 ms" style text from hardware timestamp tests: that cap does not exist.

## Measurements

Software WebGPU (SwiftShader, 4-core container), 32 changed render browser files, run with two
extra busy CPU cores: 32 files, 60 tests passed. Earlier runs without extra load: 2 of 2 passed.
Largest numbers seen: builders-gate/orbital-relays/rim-launch-plumes encode 2.2 to 3.9 ms with
the GPU wait inside the timer, 0.02 to 0.05 ms after moving it out (cap 5 ms). One run with three
busy cores had `arch-earthshine` at 0.74 ms against the old 0.5 ms cap, which measured a whole
frame against a single pass's budget; now 5 ms.
Node: `packCloudVirgaInto` 0.012 ms (cap 1.5), `packIcebergDriftInto` 0.011 ms (cap 0.5).

## Left open

- Issue numbers in comments (about 4,600 lines, mostly closed issues) were not swept.
- `meteor-shower`, `arch-sunbeams`, `arch-optics` cap a whole frame at 50 ms with no stated
  budget; left as they are.
