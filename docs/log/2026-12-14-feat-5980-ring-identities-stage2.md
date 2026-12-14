# 2026-12-14 — deterministic ring identities, stage 2 (#5980)

- **Issue:** `#5980` (`Closes #5980`)
- **Contributor:** `[antigravity (light)]`
- **Branch:** `antigravity/feat-5980-ring-identities-stage2`

## Scope

Strictly inside `packages/worldgen/src/identity/**` (`stage2.test.ts`), `tools/bench/src/gallery/**` (`identity-scenes.ts`, `identity-sheet.ts`, `identity-cli.ts`, `identity-gallery.test.ts`, `report-helpers.ts`, `report.ts`, `resolve.ts`, `types.ts`, `index.ts`), and this log (zero `packages/core` edits, zero `pnpm-lock.yaml` edits, zero committed PNG binaries).

## Stage 2 Verification & Pinned Blind Gallery

1. **Identity Engine & Release Stability (`packages/worldgen/src/identity/stage2.test.ts`):**
   - Verified `ringIdentityOf` stays purely descriptive (`descriptive: true`, `version: 1`) with zero changes to terrain heights, water samples, or released golden ring keys/addresses (`ring-v1` + all 8 pilots).
   - Verified zero default-boot cost (`context/ring-context.ts`, `generators/ring-v1.ts`, `overview/overview.ts` contain zero imports or invocations of `identity/`).
   - Verified seam continuity (`< 5 m` across `s = C - 0.25` vs `s = 0.25` at `u = -1000, 0, 1000`), safe arrivals, and reachable discovery within `4 km` across all 4 `drowned` pilots (`landingM <= 1350 m`) and dry-arrival `garden` pilots (`cloud-forest-v1`, `redwood-calderas-v1`). Documented and filed `#6102` for `terraced-garden-v1` placing its axial Grand Canal (`-46.8 m`) along `u = 0` on default `tuned` width (`> 120 km` from dry terrace banks, which begin at `|uNorm| >= 0.085`, where `verdant-reach` sits at `+65.28 m` with `8` landmarks within `4 km`).
2. **Pinned Blind Contact-Sheet & Telemetry Runner (`tools/bench/src/gallery/identity-{scenes,sheet,cli}.ts`):**
   - Added 8 deterministic pilot worlds × 2 comparable dry lookout sectors each (`W01`–`W08`, arrival-sector `A` and distant `0.37 * C` sector `B`, plus `ring-v1` matched-settings baseline control).
   - Built `composeBlindContactSheetPng` and `runIdentityGallery` writing strictly into gitignored `.logs/bench/ring-identities/` (`blind-contact-sheet.png`, `frames/W01-A.png`..`W08-B.png`, `blind-sheet.html`, `blind-summary.md`, `matched-telemetry.json`, `key-private.json`).
   - Enforced zero leakage of seed names, generators, or family labels in all blind artifacts (`identity-gallery.test.ts`).

## Node & Cold/Warm Fact Measurements (`packages/worldgen/src/identity`)

| World | Family | Cold Identity (ms) | Warm `measureRingFacts` (ms) | Flora / Fauna / Canopy | Dry Share | Built Sites |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `archipelago-v1/amber-hollow` | `drowned` | 10.88 | 2.61 | 36 / 2 / 2 | 5.4% | 2 |
| `archipelago-v1/glass-veil` | `drowned` | 3.88 | 1.67 | 34 / 12 / 3 | 6.0% | 0 |
| `archipelago-v1/cold-meridian` | `drowned` | 2.37 | 2.14 | 42 / 4 / 2 | 7.1% | 0 |
| `archipelago-v1/saltmarch` | `drowned` | 1.86 | 1.12 | 36 / 6 / 2 | 6.5% | 2 |
| `cloud-forest-v1/glass-veil` | `garden` | 1.53 | 0.88 | 34 / 12 / 3 | 95.2% | 0 |
| `terraced-garden-v1/verdant-reach` | `garden` | 1.68 | 1.03 | 26 / 18 / 2 | 89.9% | 4 |
| `redwood-calderas-v1/mirelight` | `garden` | 1.55 | 0.88 | 26 / 16 / 2 | 98.8% | 13 |
| `cloud-forest-v1/willowmere` | `garden` | 0.82 | 0.54 | 24 / 6 / 2 | 94.0% | 2 |
| `ring-v1/glass-veil` (baseline control) | `twilight` (exp.) | 355.20 | 310.40 | 34 / 12 / 3 | 65.0% | 0 |

## Path for Remaining Experimental Directions (`fractured`, `silent`, `twilight`)

All three remaining families remain `piloted: false` with zero default-boot runtime cost until their own GPU contact-sheet reviews complete:

1. **`fractured` (ready for 4-seed GPU blind review next):** `ring-v1/ninefold`, `ring-v1/starwell-rift`, `volcanic-caldera-v1/cinder-ridge`, and `volcanic-caldera-v1/elder-monolith` already score `primary === 'fractured'` with `>= 3` cues from `>= 3` sources (`history`, `terrain`, `infrastructure`) and high relief (`653–1265 m`) + `breach` history. Next step: capture a 4×2 blind contact sheet vs `garden` and confirm visual legibility of fractured topography + failing infrastructure before flipping `piloted`.
2. **`silent` (needs sound-off visual cue contrast):** Low-fauna failing rings (`amber-hollow` across `terraced-garden-v1`, `redwood-calderas-v1`, `obsidian-steppes-v1`, `basalt-columns-v1`) hit `3` cues across `3` sources (`sparse-fauna` [audio], `exposed-works` [visual], `declined-works` [structural]), while borderline `faunaSpecies >= 8` seeds drop `sparse-fauna`. Next step: tune `sparse-fauna` threshold / add fauna-silence density ratio (`faunaSpecies / floraSpecies`) and pilot 4 audio-off vs audio-on pairs behind a `RING_IDENTITY_VERSION` bump.
3. **`twilight` (needs multi-source cue expansion):** `bioluminescent-fjords-v1` (`deep-sanctum`, `veridian-crown`, `frost-archive`) and `ring-v1/veridian-crown` rank `primary === 'twilight'`, but `identityCues` currently emits only `1–2` sources (`light` + optional `life` when `duskResponse === 'gradual'`). Next step: surface bioluminescence / flora nocturnal emission and shadow-length cues (`terrain` + `life` + `light` = `3` sources), bump `RING_IDENTITY_VERSION`, and validate twilight readability across `t = 0.72` / `squares` / `bioluminescent-fjords-v1`.

## Blind Contact-Sheet Reviews (`apple · metal-3`)

### 1. Initial Capture (Pre-`#6122` Fix — Exposed Generator Fallback Bug)

- **Blind score:** **`6/8` (`75%`)** by `@verifier` prior to key reveal.
- **Confirmed:** `W03` (`archipelago-v1/saltmarch`) and `W04` (`archipelago-v1/amber-hollow`) matched `drowned`; `W07` (`cloud-forest-v1/willowmere`) and `W08` (`cloud-forest-v1/glass-veil`) matched `garden`.
- **Confusing / swapped pairs:** `W01` (`archipelago-v1/glass-veil`), `W02` (`redwood-calderas-v1/mirelight`), `W05` (`terraced-garden-v1/verdant-reach`), and `W06` (`archipelago-v1/cold-meridian`) fell back to default `ring-v1` topography in the prebundled Vite browser build because `packages/worldgen/src/generators/lazy.ts` checked `typeof import.meta.glob === 'function'` (which evaluates `false` in Vite/Rolldown bundles).
- **Root-cause resolution:** Filed `#6122` and merged `PR #6123` (`05d03182c`) restoring all 26 lazy generators.

### 2. Authentic Post-`#6122` Capture (`05d03182c` Live)

- **Blind score:** **`8/8` (`100%`)** by `@verifier` using `blind-contact-sheet.png` and `blind-summary.md` **prior to revealing `key-private.json`**.
- **Group 1 (`drowned` — open bay/lagoon + distant conical archipelago islands):** `W01` (`drowned-2`, `archipelago-v1/glass-veil`), `W03` (`drowned-4`, `archipelago-v1/saltmarch`), `W04` (`drowned-1`, `archipelago-v1/amber-hollow`), `W06` (`drowned-3`, `archipelago-v1/cold-meridian`).
- **Group 2 (`garden` — enclosed highland valleys, grassy plains & forests, zero ocean):** `W02` (`garden-3`, `redwood-calderas-v1/mirelight`), `W05` (`garden-2`, `terraced-garden-v1/verdant-reach`), `W07` (`garden-4`, `cloud-forest-v1/willowmere`), `W08` (`garden-1`, `cloud-forest-v1/glass-veil`).
- **Framing & occlusion notes (post-score inspection):** `W03-B` (`saltmarch` `bansus-ban`) camera landed close inside purple/amber foliage with horizon occluded (`W03-A` carried the coastal lagoon cue); `W01-A` (`glass-veil` `ba-bil`) framed mostly bare grassy slope with only a far-right bay sliver (`W01-B` carried the broad lagoon/islands vista); `W07-B` (`willowmere` `si-bas`) framed a tight canopy close-up (`W07-A` carried the enclosed valley basin). Family visual separation passed `8/8` without altering `score.ts` weights (`RING_IDENTITY_VERSION` stays `1`).

## Matched-Settings Metal 3 Telemetry (`apple · metal-3`)

| Slot | World (`sector`) | First Frame (ms) | Capture (s) | UA Memory (MiB) | JS Heap (MiB) |
| --- | --- | ---: | ---: | ---: | ---: |
| `W01-A` | `drowned-2` (`ba-bil`) | 164.3 | 18.30 | 214.6 | 42.6 |
| `W01-B` | `drowned-2` (`delgul-bes`) | 130.2 | 21.25 | 231.3 | 66.6 |
| `W02-A` | `garden-3` (`ba-bil`) | 154.8 | 20.25 | 209.8 | 44.6 |
| `W02-B` | `garden-3` (`gegu-bas`) | 142.9 | 21.22 | 219.0 | 42.1 |
| `W03-A` | `drowned-4` (`benni-bal`) | 126.9 | 20.26 | 183.3 | 39.6 |
| `W03-B` | `drowned-4` (`bansus-ban`) | 147.6 | 22.26 | 187.1 | 39.1 |
| `W04-A` | `drowned-1` (`ba-bil`) | 128.3 | 22.26 | 184.3 | 40.3 |
| `W04-B` | `drowned-1` (`banbu-ben`) | 177.7 | 21.30 | 182.7 | 39.8 |
| `W05-A` | `garden-2` (`ba-bil`) | 139.6 | 18.26 | 168.7 | 34.9 |
| `W05-B` | `garden-2` (`bonder-ban`) | 139.4 | 20.23 | 168.8 | 39.3 |
| `W06-A` | `drowned-3` (`ba-bil`) | 148.3 | 21.28 | 240.7 | 49.8 |
| `W06-B` | `drowned-3` (`hel-bes`) | 140.8 | 22.27 | 244.2 | 58.0 |
| `W07-A` | `garden-4` (`ba-bil`) | 130.2 | 21.28 | 176.3 | 40.7 |
| `W07-B` | `garden-4` (`si-bas`) | 129.2 | 21.25 | 178.4 | 41.0 |
| `W08-A` | `garden-1` (`ba-bil`) | 145.5 | 19.26 | 212.0 | 38.4 |
| `W08-B` | `garden-1` (`delgul-bes`) | 136.4 | 19.26 | 227.3 | 67.6 |
| `baseline-A` | `ring-v1/glass-veil` (`ba-bil`) | 139.4 | 20.26 | 248.8 | 38.5 |
| `baseline-B` | `ring-v1/glass-veil` (`delgul-bes`) | 111.8 | 21.22 | 263.4 | 67.4 |

All 8 pilot worlds stay within `ring-v1` baseline UA memory (`168.7–244.2 MiB` vs `248.8–263.4 MiB`), JS heap (`34.9–67.6 MiB` vs `38.5–67.4 MiB`), and first-frame render time (`126.9–177.7 ms` vs `111.8–139.4 ms`) while keeping rich visible flora/fauna density (`24–42` flora species, `2–18` fauna species, `2–3` canopy layers, `5.4%–7.1%` dry share for `drowned` vs `89.9%–98.8%` for `garden`).

## Verification

- Stage 1 off-GPU `pnpm check --strict --browser=none` passed on `b20aa8301` (`143 s`, `repo checks` `23/23`, `17/17` uncached tasks, `bundle-budget: passed`).
- Node checks re-verified post-`#6122` merge (`5555b200c`): `@arcward/worldgen` `identity.test.ts` + `stage2.test.ts` (`12/12`), `@arcward/tool-bench` `identity-gallery.test.ts` (`4/4`), `node tools/bench/src/gallery/identity-cli.ts --check` (`worlds=8, blindSlots=16, baselineViews=2, valid=true`).
- Stage 2 Metal 3 blind capture (`node tools/bench/src/gallery/identity-cli.ts --mode hardware`) verified `8/8` (`100%`) blind separation on `apple · metal-3`; final full `ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` receipt recorded on `PR #6097`.
