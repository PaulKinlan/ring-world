# Quiet Wonder & Discovery Loop Plan (`#5375`)

- **Date:** `2026-12-12`
- **Author:** `[antigravity gemini-flash-next]` (`player-controller`)
- **Tracks:** `#5375` (Quiet Wonder, Visible Lore & Discovery Goals), `#4853` (M3 Exit Gate), `#5374` (Deep Sweep — Serene Core)
- **Aligned Decision Records (accepted by Paul, `2026-12-12`):**
  - `docs/decisions/2026-12-12-quiet-wonder-discovery-loop.md`
  - `docs/decisions/2026-12-12-deep-sweep-serene-core-and-pruning.md`
  - `docs/decisions/2026-12-12-html-in-canvas-glass-hud-and-world-screens.md`
- **Aligned Proposed Decision Record (status `proposed`, pending Paul's formal acceptance; guided by `#5224`):**
  - `docs/decisions/2026-12-12-minimal-default-hud.md`
- **Complements:** `docs/reviews/2026-12-12-deep-sweep-inventory.md` (`PR #5383` Section 5.5) and `docs/reviews/2026-12-11-m3-living-ring-exit-gate.md`

---

## 1. Executive Summary

Players opening bare `/` see an expansive sky and terrain, yet repeatedly ask *"what's next?"* and rarely encounter monoliths, ruins, settlements, or world lore — even though Arcward already implements `@arcward/worldgen` (`lore`, `modelSitesFor`, `featuresNear`, `vista-hunt`), `@arcward/render` (`HeroLandmarksPass`, `HabitatLightsPass`, `InscriptionPass`, `EchoStonesPass`), and `apps/web` (`first-light`, `lore-decoder`, `echo-stones`, `vista-hunts`, `first-lap`, `waypoints`, `seed-carrying`, `ring-repairs`, `signal-fires`).

This plan identifies the **five concrete structural disconnects** in `origin/main` (`94ee790d5`) and breaks them into **five disjoint, parallelizable engineering tasks across Wave 31 and Wave 32** (`docs/tasks/`), strictly compatible with `#5374`'s ~41-flag Serene Bare `/` budget and `#5374` single-owner HUD discipline (`apps/web/src/skeleton/wire.ts`, `2026-12-12-minimal-default-hud.md`).

---

## 2. Codebase Audit: Why Bare `/` Misses Lore, Monoliths, Life & Purpose Today

| Disconnect | Exact Root Cause Verified in `origin/main` (`94ee790d5`) | Impact on First-Time Player |
| --- | --- | --- |
| **1. `hero-landmarks` & `habitat-lights` are dark on bare `/`** | `HeroLandmarksPass` (`packages/render/src/hero-landmarks/pass.ts`, order 234, `4.5 km` range, 3 archetypes: monolith / portal arch / trailhead spire) and `HabitatLightsPass` (`packages/render/src/habitat-lights/pass.ts`, order 292, `8 km` nocturnal glow, `0` draws when `sunVis > 0.35`) coalesce cleanly into `ctx.sharedColorPass`, yet neither is in `SKELETON_DEFAULT_FLAGS`, `LIVING_RING_DEFAULT_FLAGS`, `WORLD_OBJECTS_DEFAULT_FLAGS`, or `apps/web/src/flags/*.ts` — both only activate inside opt-in `?flags=living-explore` (`apps/web/src/living-explore/configure.ts:79,83`). See `apps/web/src/skeleton/wire.test.ts:210`. | Zero long-range monolith beacons by day and zero warm valley settlement clusters at dusk/night. |
| **2. Arrival (`start-view-search`) & `first-light` never frame a structure or monolith** | `MODEL_SITE_CELL_M = 2048` m and `MODEL_SITE_RULES.pristine.clusterChance = 0.03` / `weathered = 0.06` (`packages/worldgen/src/models/sites.ts:53,92-97`), while GLB LODs cap at `1,600 m` (`assets/models/manifest.json`). Meanwhile `openStartForRing` (`apps/web/src/integration/start-view-search.ts`) searches strictly for open terrain horizons near `{ ts0: 0, s: 0, u: 0 }`, and `pickFirstLightTarget` (`apps/web/src/first-light/sequence.ts:105-123`) filters only terrain `featuresNear` (`peak`, `ridge`, `vista`, etc.). Moreover, `packHeroLandmarksInto` lives in Layer-6 `packages/render/src/hero-landmarks/placement.ts`, inaccessible to `@arcward/worldgen` and `start-view-search`. | Players arrive >2 km from any ruin/station cluster (`0` structures visible in GLB draw distance) and `first-light` looks at bare terrain only. |
| **3. Builders' lore (`lore-decoder`) stays hidden behind `Shift+L` and misses monoliths/ruins** | `lore-decoder` (`DOCKED_TOOLS_DEFAULT_FLAGS`, `apps/web/src/lore-decoder/boot.ts`) generates `RingHistory` (`packages/worldgen/src/lore/history.ts`) and 4 local offsets + `featuresNear` (`scanSiteInscriptions`, `L382-459`), sending 3D glyph slabs to `InscriptionPass`. However: (a) it never queries `modelSitesFor` ruins/stations or hero landmarks, so carved glyphs do not anchor onto visible ruins/monoliths; (b) `studyInscription` runs only on sim `'survey'`/`'discovery'` messages (`L697`) or explicit clicks inside the `Shift+L` dialog — physically walking/flying up to a monolith triggers **zero** ambient inscription whisper. | Worlds feel mute and ahistorical even though rich procedural Builders' histories exist in `@arcward/worldgen`. |
| **4. `echo-stones` is default-on yet rings arrive empty** | `echo-stones` is in `WORLD_OBJECTS_DEFAULT_FLAGS` (`apps/web/src/skeleton/wire.ts:92`), but `apps/web/src/echo-stones/boot.ts` loads only user-authored stones in `RingEchoStoneLog` (private OPFS/IDB or shared `/w/`). A fresh private ring starts with 0 Echo-Stones unless the player notices `KeyN` inside Tools. | Empty monolith valleys with no discoverable acoustic relics. |
| **5. Quiet "What's Next?" goals sit off behind disconnected `?flags=`** | `first-light` (`defaultEnabled: true`) fades away `4.5 s` after its 4-step intro (`apps/web/src/first-light/boot.ts:31`), leaving no follow-on thread. Meanwhile `vista-hunts` (`flags/web-vista-hunts.ts`), `first-lap` (`flags/web-first-lap.ts`: `defaultEnabled: false`), `waypoints` (`flags/waypoints.ts`), `seed-carrying` (`flags/web-seed-carrying.ts`), `ring-repairs` (`flags/web-ring-repairs.ts`), and `signal-fires` (`flags/web-signal-fires.ts`) are all OFF on bare `/`, while premature M5 `gear` remains in `DOCKED_TOOLS_DEFAULT_FLAGS` (`wire.ts:106`). | After 60 seconds of walking/gliding, players have no gentle goal pulling them across vistas, valleys, or round the ring. |

---

## 3. Architecture & Alignment With `#5374` (Serene Core) and `#4853` (M3 Exit Gate)

To honor both **Paul's minimal HUD bar** (`2026-12-12-minimal-default-hud.md`) and **Serene Bare `/`** (`2026-12-12-deep-sweep-serene-core-and-pruning.md`), Quiet Wonder must **NOT** restore modal popups, bottom launcher strips, or 5 corner widgets:

1. **Zero-HUD World Evidence First (Phase 1):**
   - **Sightline on Arrival (`start-view-search` + `first-light`):** Prefer a dry open-horizon spot within `150–600 m` facing a deterministic `hero-landmarks` monolith/portal/spire or `modelSitesFor` ruin/station cluster (`< 35 ms` worker budget, no floating targets over water or Option B glass bays).
   - **World Passes:** Graduate `hero-landmarks` (monoliths/portals/spires visible up to `4.5 km`) and dusk/night `habitat-lights` (`sunVis <= 0.35`, `0` daylight GPU cost) into core defaults with `?q=low` / `?flags=no-*` gating, updating `wire.test.ts:210`'s blanket exclusion per Paul's accepted `2026-12-12-quiet-wonder-discovery-loop.md` (point 1: distant nocturnal settlement glow on the horizon). Note that this does **not** overturn `2026-12-07-tone-varies-per-ring.md` (per-ring population variance) or declare every ring densely inhabited; keep `habitat-lights` controllable via `?flags=no-habitat-lights` and Options so barren/empty rings stay clean.
   - **Living Relics at Landmarks:** Seed 2–4 read-only ancient `echo-stones` near settlement/monolith anchors (not consuming the player's `24`-stone placement cap, still honoring strict press-to-play & silent vacuum/wrecked rules) and anchor `lore-decoder` `InscriptionPass` glyphs at those ruins/monoliths.
2. **Ambient Story Without Modal Churn:**
   - **Approach Whispers (`lore-decoder`):** Walking or hovering within `<= 45 m` of an unstudied monolith/ruin/inscription whispers a concise 1-line decoded fragment via polite `[role="status"]` / caption event (`arcward:lore-whisper`) and advances progressive glyph study without opening a dialog; `Shift+L` stays tucked in `Tools` for players who want the full ring chronology and 24-glyph codex.
3. **Calm "What's Next?" Continuity (Phase 2 — Single Discovery Thread):**
   - Graduate `season-look` (`9/9` Land-Through-the-Year PRs now live on `main`, closing `#4853` season trail), `vista-hunts`, `first-lap`, and calm `waypoints` markers (`1` non-blocking compass cue + tucked **Goals / Journal** card inside `Tools` / `Tab`, **never** stacking multiple fixed corner pills on bare `/`), while removing premature M5 `gear` from `DOCKED_TOOLS_DEFAULT_FLAGS`.
   - When `first-light` completes its arrival beat (identifying the nearby monolith & arch), gently hand off to one quiet optional thread (*"Seek today's Vista Hunt (`V`) · Walk a First Lap round the ring (`L`) · Read ring lore (`Shift+L`)"*), leaving bare `/` serene whenever dismissed or in `?benchShot=1` Clean View.
4. **M4 Shared Worlds Progression (`ring-repairs`, `seed-carrying`, `signal-fires`, `ring-of-the-day`):**
   - Surface `seed-carrying` (single-player groves + arch texel change) and `ring-repairs` / `signal-fires` inside the same unified **Discovery / World** panel on `/w/` shared worlds (and single-player opt-in on `/r/`), retiring `live-presence`'s misleading demo explorers (`#4852`) once real shared `signal-fires` and `day-atlas` activity populate `/w/` and Ring of the Day.

---

## 4. Layer-Safe Sharded Task Graph (Waves 31–32, Disjoint `owns`)

All five tasks below have `0` overlapping `owns` within the same wave and respect `packages/render/AGENTS.md` Layer 6 boundaries (`@arcward/render` never imports `@arcward/worldgen`; `@arcward/worldgen` stays Layer 4 `@arcward/core`/`@arcward/detmath`/`@arcward/rng` only; `apps/web` Layer 7 composes both).

| Wave | Task ID | Package | Size | Critical Path | Owns | Depends On |
| --- | --- | --- | --- | --- | --- | --- |
| **31** | `worldgen-hero-landmark-sites` (`docs/tasks/worldgen-hero-landmark-sites.md`) | `packages/worldgen` | `S` | `true` | `packages/worldgen/src/landmarks/**`, `packages/worldgen/src/index.ts` | `worldgen-terrain` |
| **31** | `web-lore-approach-whispers` (`docs/tasks/web-lore-approach-whispers.md`) | `apps/web` | `S` | `false` | `apps/web/src/lore-decoder/**` | `worldgen-lore`, `worldgen-model-sites`, `web-lore-decoder-flag` |
| **31** | `web-seed-ancient-echo-stones` (`docs/tasks/web-seed-ancient-echo-stones.md`) | `apps/web` | `S` | `false` | `apps/web/src/echo-stones/**` | `audio-echo-stones`, `worldgen-model-sites` |
| **32** | `web-arrival-monolith-sightline` (`docs/tasks/web-arrival-monolith-sightline.md`) | `apps/web` | `M` | `true` | `apps/web/src/integration/start-view-search.ts`, `apps/web/src/integration/start-view.test.ts`, `apps/web/src/first-light/**` | `m1-integration`, `worldgen-model-sites`, `worldgen-hero-landmark-sites` |
| **32** | `web-quiet-wonder-core-graduation` (`docs/tasks/web-quiet-wonder-core-graduation.md`) | `apps/web` | `M` | `true` | `apps/web/src/flags/{web-vista-hunts,web-first-lap,web-season-look,web-arch-telescope}.ts`, `apps/web/src/skeleton/{wire.ts,wire.test.ts,minimal-hud.browser.test.ts}`, `apps/web/src/vista-hunts/**`, `apps/web/src/first-lap/**`, `apps/web/src/tool-dock/**`, `README.md` | `web-arrival-monolith-sightline`, `web-lore-approach-whispers`, `web-seed-ancient-echo-stones`, `web-vista-hunts`, `web-first-lap`, `web-season-look` |

### Coordination & Conflict Notes

1. **Wave 31 is 100% immediately claimable:** `worldgen-hero-landmark-sites`, `web-lore-approach-whispers`, and `web-seed-ancient-echo-stones` touch strictly disjoint folders and have zero overlap with open `#5361`, `#5315`, `#5316`, `#5322`, `#5323`, `#5331`, `#5376`, or `#5377` work.
2. **Coordinate `wire.ts` edits with `#5374` Deep Sweep:** Wave 32's `web-quiet-wonder-core-graduation` is the **sole** Quiet Wonder owner of `apps/web/src/skeleton/wire.ts` and `README.md` (`flags:doc`), sequenced after Wave 31 arrival/lore/echo-stone pieces are verified and landed.
3. **Standalone `apps/web/src/flags/hero-landmarks.ts` & `habitat-lights.ts`:** `hero-landmarks` and `habitat-lights` currently rely on worker-only pass names (`apps/web/src/flag-hub/render-pass-flags.ts`, `packages/render/src/frame/passes-lazy.ts`). `web-quiet-wonder-core-graduation` adds minimal descriptor flags or wires them directly in `WORLD_OBJECTS_DEFAULT_FLAGS` / `LIVING_RING_DEFAULT_FLAGS`, paired with Metal 3 `<= 0.15 ms` verification (closing the remaining `#4853` checklist items alongside `#5375`).
4. **M4 Phase 3 Follow-Up (Wave 33, post-Wave 32):** Graduate `seed-carrying` (single-player + `/w/` arch groves) and live `/w/` `signal-fires` + `ring-repairs` + `ring-of-the-day` into the single tucked **Goals / World** discovery panel once Wave 32 establishes the serene HUD rhythm, retiring the static demo explorer feed (`#4852`).

---

## 5. Verification Bar for Wave 31–32 Tasks

- **Zero regressions to `#5374` cold-boot budget:** `worldgen-hero-landmark-sites` uses O(1) pure arithmetic + `@arcward/detmath`/`@arcward/rng` (`0` DOM/three/worker static bloat; `< 0.5 ms` query for the default `2,400 m` query radius matching `docs/tasks/worldgen-hero-landmark-sites.md`, while `HeroLandmarksPass` renders landmarks up to `4.5 km`). `apps/web` main-entry bundle checks (`bundle-diet.test.ts`) stay green.
- **Zero regressions to `#5224` minimal default HUD:** No unrequested fixed HUD pills, zero overlap at `1440×900` and `390×844` (`minimal-hud.browser.test.ts`), `.aw-clean` (`?benchShot=1`) hides every whisper/prompt cleanly, zero `innerHTML` sinks.
- **O'Neill Cylinder & Ring Wrap Safety:** All site queries wrap seamlessly across `s = 0 / C` and exclude `Option B` transparent skylight windows (`bands >= 2`, `oneill-banded-v1`).
- **Real Hardware Gate (for `hero-landmarks` / `habitat-lights` graduation):** Confirm Apple Metal 3 hero/laptop timings via `packages/render/src/hero-landmarks/pass.browser.test.ts` and `packages/render/src/habitat-lights/pass.browser.test.ts` + full-page `?q=low` gate (`lowStart` skips them).
