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

## Verification

- Stage 1 off-GPU: pending `pnpm check --strict --browser=none` commit receipt on Draft `PR #6097`.
- Stage 2 GPU (`[chromium-slot]`): pending live Metal 3 unlabelled blind contact sheet (`node tools/bench/src/gallery/identity-cli.ts --mode hardware`), `@verifier` blind grouping & cue description prior to key reveal, matched-settings first-frame/memory/density table, and full `pnpm check --strict`.
