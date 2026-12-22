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

## 2026-12-22: review fixes (thread "Land all open pull requests")

Independent review on 010d84d57 asked for changes:
- `software-timing-limits` only knew `isSw*`/`isSoftware*` flags. It now also matches `software`,
  `sw` and a `.software` field (`tier.software`), and only on upper bounds (`toBeLessThan`, cap
  variables), so a pixel-shift `toBeGreaterThan(tier.software ? 0.75 : 1.0)` in trees is not a
  timing limit. The eight two-tier caps it then found (snow-squalls, canopy-spores, canyon-shimmer,
  caldera-glow, water, clouds, sky-delighters, sky-trails) now use their hardware cap on every
  adapter; all eight files pass on SwiftShader in a cloud container.
- `comment-hygiene` now fails when an allowlist entry is above its file's count, so stale caps
  must be lowered or removed and the list can only go down.
- craft-sonic-cone's header comment named the old two-tier cap; it now describes the timestamp
  budget helper.
- endcap-veil and arch-earthshine: their caps went from 0.5 ms to 5.0 ms on hardware on purpose,
  because those tests time a whole renderer frame (0.5 ms frame budget x 10); `pnpm bench` holds
  each pass's own 0.05 ms budget.
