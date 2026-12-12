# Deep Sweep: Serene Bare `/`, Redundant Code Pruning & Continuous Perf Architecture

- Status: accepted
- Date: 2026-12-12
- Decided by: Paul, 2026-12-12 11:07 PST (card response on `#5374`, selecting "Serene bare `/` (~35-45 core flags)")

## Context

On `origin/main` (`94ee790d5`), Arcward accumulated **279 feature flags** (`134` ON by default, `145` OFF), including `51` High-quality scenery passes, `3` concurrent audio stacks (`audio-director`, `audio-soundscape`, `audio-stings` plus `audio-ambience`), `4` overlapping weather flags, premature M5/M6 tools (`gear`, `system-space`, `transit`) docked on bare `/`, `14` Earth-animal render passes contradicting `2026-12-08-life-native-to-the-ring`, and several duplicated visual/sky passes. Bare `/` downloads `448.4 kB` raw (`149.2 kB` gz) in initial HTML entry/preloads, `389.9 kB` raw (`100.8 kB` gz) in `onboarding-boot`, and `3,385.1 kB` raw (`1,138.8 kB` gz) across `94` default-active `pass-*.js` worker chunks.

This departs from the core product vision (*stand, walk, look up — calm, vast, awe-inspiring ringworld*) and slows cold boot, shader compilation, mobile performance, and maintenance.

## Decision

1. **Adopt a Serene Core bare `/` target of ~35–45 default-on flags** (exact 42-flag target documented in `docs/reviews/2026-12-12-deep-sweep-inventory.md`):
   - Keep essential platform/boot/quality/mobile/input/M1.5 visuals, restrained Living Ring core (`fauna`, `ecology`, `weather`, `underground-caves`, `micro-life`, `sky-delighters`), `models`, `craft` (lazy-launched), `first-light`, `photo-mode`, and consolidated `audio-director` ON by default.
   - Demote the noisy `51` `SCENERY_DEFAULT_FLAGS` stack (retaining `arch-optics` or `?q=ultra` / `?flags=scenery` opt-in), premature M5/M6 defaults (`gear`, `system-space`), secondary HUD panels (`ring-minimap`, `ring-thermals`, `field-guide`, `expedition-journal`, `sound-mixer`, `flight-autopilot`, `coriolis-hops`, `hydro-skimmer`, `rim-ascender`, `chord-drive`, `world-lab`), and M4 unfinished demo-social flags (`live-presence`, `shared-edits`, `shared-world-sync`) off bare `/` until ready per `#4852` / `#5375`.
2. **Consolidate overlapping stacks & graduate plumbing flags:**
   - Merge `audio-ambience`, `audio-soundscape`, `audio-stings` under unified `audio-director` (`#5308`).
   - Merge `weather-precip` / `weather-coupled` into `weather`, `caves-lighting` into `underground-caves`, and graduate internal plumbing (`render-sky`/`render-atmosphere` M1 fallbacks, `ui-adaptive-scrim`, `keyboard-lock`, `compat-request`, `app-sector-link-landing`) cleanly without changing user behavior.
3. **Prune genuinely dead, duplicate, and lore-contradicting code without losing real quality:**
   - Remove the `14` Earth-animal passes contradicting `2026-12-08-life-native-to-the-ring`, duplicate sky/halo/cloud/glow/mist render passes, 9-line pass alias wrappers (`shader-debug-{depth,distance,normals}` once unified), and repeated ~105-line `page + render` flag boilerplate.
4. **Drive cold-boot & mobile JS diets (`#4765`, `#5374`) and launch systematic perf tracking (`#5376`):**
   - Replace eager `import.meta.glob('../flags/*.ts')` (`configure-*.js` `42.3 kB` gz), trim `EAGER_PANELS` inside `onboarding-boot` (`100.8 kB` gz), decouple `packages/detmath`/`light`/`content` off `layout-*.js` (`59.1 kB` gz), and pair removals with `#5376` benchmarks and WAT/WASM vs JS/TS parity/speedup gates.

## Consequences

- Default-on flags shrink by ~70% (`134 -> ~42`), cutting ~50–60 render passes (`>450 kB` gz) and hundreds of kB gz of eager/boot JS off bare `/` cold boot while every non-deleted feature stays reachable via `?flags=` or Options/Explore graduation.
- This supersedes `2026-12-11-scenery-extras-on` and narrows `2026-12-11-flags-on-as-much-as-possible` on bare `/` defaults.
- Deletion and demotion PRs land incrementally behind `docs/reviews/2026-12-12-deep-sweep-inventory.md` (`Refs #5374, #4765`), keeping tests, strict checks, and mobile/Metal 3 budgets green at each step.
