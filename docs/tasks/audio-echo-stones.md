---
id: audio-echo-stones
title: "Procedural Resonance Echo-Stones: spatial formant/harmonic motifs, Tier 1 phrase captions, and OPFS persistence (#193)"
milestone: M2
wave: 14
package: packages/audio
owns:
  - packages/audio/src/echo-stones/**
  - packages/audio/src/index.ts               # additive re-exports only
  - packages/sim/src/echo-stones/**
  - packages/sim/src/index.ts                 # additive re-exports only
  - packages/ui/src/panels/echo-stones/**     # dormant unless ?flags=echo-stones is active
  - packages/ui/src/index.ts                  # additive re-exports only (ECHO_STONES_* events & types)
  - packages/ui/src/mount.browser.test.ts     # additive 'echo-stones' discovery entry only
  - apps/web/src/echo-stones/**               # OPFS/IDB private store, spatial audio bridge, KeyN composer
  - apps/web/src/flags/echo-stones.ts
  - apps/web/src/flags/echo-stones.test.ts
  - apps/web/src/flags/echo-stones.browser.test.ts
depends_on:
  - sim-signal-cairns
  - audio-soundscape
  - app-atlas-store
  - ui-adaptive-scrim
  - ui-atlas-and-waypoints
critical_path: false
size: M
design:
  - 07-world-addresses.md
  - 20-core-loop.md
  - 22-multiplayer.md
  - 25-audio.md
  - 28-lore-and-discovery.md
  - 30-accessibility.md
---

## Goal

Bring physical **Resonance Echo-Stones** (`#193`, `docs/design/25-audio.md`, `docs/design/22-multiplayer.md`, `docs/design/30-accessibility.md`) to Arcward behind `?flags=echo-stones` as a **100% zero-moderation, zero-server v1**: explorers place weathered harmonic/crystal Echo-Stones in the terrain carrying a **synthesized resonant harmonic/formant cadence motif** paired with a **closed Tier 1 builder-phrase caption** (reusing `CairnPhrase` from `sim-signal-cairns`). Walking within `48 m` reveals a subtle spatial proximity hum and an accessible directional proximity card; activating the stone (default **explicit press-to-play**, with an opt-in **Auto-play** toggle so quiet walks or streams are never ambushed) plays its weathered 3–5 s procedural voice-like resonance through an allocation-free `@arcward/audio` synthesizer with age-based warm patina filtering, spatial distance/air-density attenuation, smooth ambient-wind ducking, and a synchronized full-text directional caption.

Because v1 uses closed procedural audio synthesis + closed Tier 1 phrases stored privately per `RingKey` in OPFS/IndexedDB (with an author-tagged, multiplayer-ready op log), it requires **zero microphone capture, zero uploaded audio files, zero Cloudflare R2 buckets or manual secrets, zero `@arcward/core` changes, zero `packages/ui/src/mount.ts` or `types.ts` edits, and zero new `package.json` dependencies**. When shared worlds (`/w/<ring>/...`, `22-multiplayer.md`) and moderation/R2 pipelines land in M3, Opus clips plug into the exact same spatial playback, patina filter, ducking, and caption UI seam.

## Consumes

Every consumed package and symbol is verified against the workspace `package.json` manifests:

- `@arcward/core` (read-only, no contract edits; declared in `audio`, `sim`, `ui`, `web`):
  - `RingPos`, `RingSpec`, `RingKey`, `Water`, `Feature`, `deltaPosS`, `normalisePos`, `TILE_BASE_M`.
- `@arcward/obs` (read-only; declared in `audio`, `sim`, `ui`, `web`):
  - `obs.event`, `obs.count` for low-frequency lifecycle metrics (`echo_stones.place`, `echo_stones.remove`, `echo_stones.play`, `echo_stones.rejected`, `echo_stones.store.rejected`, `echo_stones.policy`); never log coordinates or free text (`32-telemetry-privacy.md`).
- `@arcward/audio` internals (read/call only; `packages/audio/package.json` depends only on `@arcward/core`, `@arcward/transport`, `@arcward/obs`, `@arcward/testkit` — **zero `@arcward/sim`, `@arcward/worldgen`, or DOM imports in DSP modules**):
  - `TptSvf`, `XorShift32`, `writeConstantPowerPan`, `clampFinite`, `clamp01`, `safeSampleRate`, `flushDenormal`, `TWO_PI` (`packages/audio/src/soundscape/dsp.ts`).
  - `cueDirectionFromPan`, `SOUNDSCAPE_CUE_COOLDOWN_MS`, `SoundscapeCueDirection` (`packages/audio/src/soundscape/cues.ts`).
  - `airDensityScale`, `DEFAULT_AIR_THICKNESS_M` (`packages/audio/src/ambience/params.ts`).
- `@arcward/sim` internals (read/call only; **zero `@arcward/audio` or `@arcward/rng` imports inside `packages/sim`**):
  - `System`, `World` (`packages/sim/src/core/types.ts`), `TICK_HZ` (`packages/sim/src/core/sim.ts`).
  - `CairnPhrase`, `DEFAULT_CAIRN_PHRASE`, `CAIRN_DIRECTIONS`, `CAIRN_SUBJECTS`, `CAIRN_DISTANCES`, `CAIRN_GLYPHS`, `isValidCairnPhrase`, `formatCairnPhrase`, `encodeCairnPhraseCode`, `decodeCairnPhraseCode` (`packages/sim/src/cairns/phrases.ts`).
  - `FeatureSource`, `ringKeyForSpec` (`packages/sim/src/atlas/state.ts`).
  - `getPlayerGround` (`packages/sim/src/player/system.ts`), `activeWater`, `isSurfaceWater` (`packages/sim/src/water/state.ts`).
- `@arcward/ringspec` & `@arcward/address` (declared in `apps/web/package.json`):
  - `ringKey` (`packages/ringspec/src/index.ts`) for per-ring private OPFS persistence keys.
  - `formatAddress` (`packages/address/src/index.ts`) for optional Echo-Stone location permalinks.
- `@arcward/ui` internals (read/call only; `packages/ui/package.json` depends only on `@arcward/core`, `@arcward/address`, `@arcward/obs`, `@arcward/testkit` — **zero `@arcward/sim` or `@arcward/audio` imports inside `packages/ui`**):
  - `Panel`, `PanelContext`, `PanelInstance`, `discoverPanels` (`packages/ui/src/mount.ts`, `packages/ui/src/types.ts`).
  - `h`, `setAttr`, `setText` (`packages/ui/src/dom.ts`), `formatLength` (`packages/ui/src/format.ts`).
  - `SCRIM_ALPHA_MIN`, `SCRIM_ALPHA_DEFAULT`, `SCRIM_ALPHA_MAX`, `scrimAlphaForLuminance` (`packages/ui/src/scrim.ts`).
  - `AUDIO_SOUNDSCAPE_CUE_EVENT`, `AudioCaptionCue`, `AudioCaptionDirection`, `directionIndicator` (`packages/ui/src/panels/audio-captions/captions.ts`).
- `apps/web`:
  - `App` (`app.spec`, `app.sim`, `app.address`, `app.readLiveView()`, `app.readCurrentView?.()`, `app.onRingChange`, `app.exitPointerLock`), `FeatureFlag` (`apps/web/src/skeleton/flags.ts`), and the non-throwing private OPFS -> IDB -> memory persistence discipline from `apps/web/src/cairns/store.ts`.

## Produces

Recommended 3-PR split so allocation-free DSP synthesis, deterministic sim op-log, and browser OPFS/UI/flag wiring land cleanly and independently:

### PR 1/3 — Procedural Resonance Echo-Stone DSP synthesizer (`packages/audio`)

Additive exports from `packages/audio/src/index.ts` backed by `packages/audio/src/echo-stones/**` (100% disjoint from `packages/audio/src/chimes/**` in `physical-artifacts`):

- **Closed acoustic catalog & types (`packages/audio/src/echo-stones/types.ts`):**
  - `ECHO_STONES_FLAG = 'echo-stones'`.
  - `ECHO_TIMBRES = ['crystal', 'brass', 'basalt', 'reed'] as const`, `EchoTimbre`.
  - `ECHO_CADENCES = ['beacon', 'welcome', 'warning', 'wonder', 'farewell', 'mystery'] as const`, `EchoCadence`.
  - `ECHO_AUDIBLE_RANGE_M = 64`, `ECHO_PROXIMITY_HUM_RANGE_M = 48`, `ECHO_PLAYBACK_DURATION_S = 3.8`, `ECHO_DUCK_GAIN = 0.42`, `ECHO_DUCK_ATTACK_S = 0.25`, `ECHO_DUCK_RELEASE_S = 0.60`.
  - `EchoStonePlaybackParams`: `{ active: boolean; timbre: EchoTimbre; cadence: EchoCadence; seed: number; patina: number; distanceM: number; pan: number; airDensity: number; mono: boolean; gain: number }`.
  - `EchoStoneRenderFrame`: `{ duckGain: number; humLevel: number; activeProgress: number; direction: SoundscapeCueDirection }`.
- **Allocation-free harmonic/formant cadence voice (`packages/audio/src/echo-stones/voice.ts`):**
  - `EchoStoneVoice` (zero per-sample or per-block heap allocations, safe inside an `AudioWorkletProcessor` or offline Node test render):
    - Generates a continuous, ultra-subtle spatial proximity hum (`<= -30 dBFS`, distance-attenuated over `0..48 m`, attenuated to `0` on vacuum rings via `airDensityScale`) when an Echo-Stone is nearby.
    - On `trigger(timbre, cadence, seed, patina)` (and `stop()` with click-free `60 ms` fadeout): renders a deterministic 3.8 s resonant 4-note harmonic/formant cadence shaped by two pre-allocated `TptSvf` bandpass vocal-formant resonators + a warmth/age-patina `TptSvf` low-pass filter (cutoff smoothly darkening from `6_000 Hz` at `patina = 0` to `1_800 Hz` at `patina = 1`, plus subtle slow pitch warmth) and constant-power stereo panning (`writeConstantPowerPan`, collapsing cleanly to center when `mono: true`).
    - Computes smooth ambient-wind `duckGain` envelope (`1.0 -> 0.42` during active cadence playback, releasing smoothly when playback finishes or the listener walks past `ECHO_AUDIBLE_RANGE_M`).
    - Guards every input against `NaN`/`Infinity`, clamps sample rate via `safeSampleRate`, and flushes denormals via `flushDenormal` on every block.
- **Web Audio playback controller (`packages/audio/src/echo-stones/player.ts`):**
  - `createEchoStonePlayer(ctx?, opts?)`: lightweight lazy-created Web Audio playback bridge (starts strictly after user gesture per `25-audio.md`, zero cost when idle, supports `preview(...)`, `play(...)`, `stop()`, `updateSpatial(params)`, `getDuckGain()`, and idempotent `dispose()`).

### PR 2/3 — Deterministic Echo-Stone op log & sim system (`packages/sim`)

Additive exports from `packages/sim/src/index.ts` backed by `packages/sim/src/echo-stones/**` (100% disjoint from `cairns/`, `markings/`, and `artifacts/`):

- **Types & validation limits (`packages/sim/src/echo-stones/types.ts`):**
  - `ECHO_STONES_FLAG = 'echo-stones'`, `ECHO_STONE_SNAPSHOT_VERSION = 1`, `ECHO_STONE_AUTHOR_LOCAL = 'local'`.
  - `MAX_ECHO_STONES_PER_RING = 24`, `MAX_ECHO_STONE_PLACE_REACH_M = 12`, `ECHO_STONE_PROTECTED_RADIUS_M = 35`, `ECHO_STONE_MAX_WATER_DEPTH_M = 0.4`, `ECHO_STONE_COOLDOWN_TICKS = 600` (`10 s` at `60 Hz`), `ECHO_STONE_WEATHERING_WINDOW_S = 259_200` (`72 sim-hours`), `ECHO_STONE_MAX_OP_HISTORY = 512`.
  - Closed-vocabulary Map-backed validators `isValidEchoTimbre(raw)` and `isValidEchoCadence(raw)` (prototype-pollution safe; zero arbitrary strings or free-text fields per `22-multiplayer.md` MP2).
  - `EchoStoneRecord`: `{ id: string; pos: RingPos; timbre: EchoTimbre; cadence: EchoCadence; phrase: CairnPhrase; author: string; createdSimS: number; seq: number }`.
  - `EchoStoneOp` (`'place' | 'remove'`, carrying `seq`, `author`, `simTimeS` — zero `Date.now()`) and `EchoStoneSnapshot { version: 1; ringKey: RingKey; nextSeq: number; stones: EchoStoneRecord[]; ops: EchoStoneOp[] }`.
- **Deterministic op log (`packages/sim/src/echo-stones/log.ts`):**
  - `RingEchoStoneLog` with `applyPlace`, `applyRemove`, `validateEchoStonePlacement` (reach, width band, protected-zone exclusion across `s = 0` via float64 `deltaPosS`, max water depth `0.4 m`, cooldown, `24`/ring cap), `computeEchoPatina(record, simTimeS)` (`[0, 1]`), `queryNearby(spec, origin, maxDistM, maxCount)` (deterministic distance + `id` ordering), `replayEchoStoneOps(ringKey, ops)`, `exportSnapshot()`, and atomic `importSnapshot(raw)` rollback on invalid/corrupt payloads.
- **Per-world runtime & auto-discovered sim system (`packages/sim/src/echo-stones/state.ts`, `system.ts`):**
  - Auto-discovered `system` (`name: 'echo-stones'`, `order: 222` — after `cairns` `215`, `markings` `218`, `artifacts` `220`; O(1) zero-allocation no-op when `?flags=echo-stones` is absent).
  - Imperative APIs: `echoStonesEnabled(world)`, `placeWorldEchoStone(world, req)`, `removeWorldEchoStone(world, id)`, `listWorldEchoStones(world)`, `queryNearbyWorldEchoStones(world, maxDistM, maxCount)`, `exportWorldEchoStoneSnapshot(world)`, `importWorldEchoStoneSnapshot(world, snapshot)`, `setWorldEchoStoneSpawnAnchor(world, pos)`.

### PR 3/3 — Accessible Echo-Stone UI, private OPFS persistence, spatial audio bridge, and `?flags=echo-stones` (`packages/ui`, `apps/web`)

- **Dormant accessible Echo-Stone panel (`packages/ui/src/panels/echo-stones/**`, additive export in `packages/ui/src/index.ts`, additive `'echo-stones'` entry in `packages/ui/src/mount.browser.test.ts`):**
  - Exports `ECHO_STONES_EVENT = 'arcward:echo-stones'`, `ECHO_STONES_ACTION_EVENT = 'arcward:echo-stones-action'`, `ECHO_STONES_READY_EVENT = 'arcward:echo-stones-ready'`, `ECHO_STONES_DATASET_KEY = 'awEchoStonesEnabled'`, and structural UI payload types from `packages/ui/src/index.ts` (zero edits to `mount.ts` or `types.ts`, zero `@arcward/sim` or `@arcward/audio` imports inside `packages/ui`).
  - Completely dormant (`hidden`, `0.000 ms`) unless `?flags=echo-stones` activates it; dispatches `ECHO_STONES_READY_EVENT` on mount and checks `ECHO_STONES_DATASET_KEY` so late-mounting `mountUi` never drops initial state (`#959`-safe!).
  - **Proximity & transcript pill:** Appears cleanly when within `48 m` of an Echo-Stone, showing directional chevron (`‹ LEFT` / `• AHEAD` / `› RIGHT`), distance, timbre/cadence label, **Play / Stop** button (explicit press-to-play default), **Auto-play nearby** toggle (`Off` default / `On`), and the full **Tier 1 phrase transcript** inside an `aria-live="polite"` region during playback so muted and deaf/hard-of-hearing explorers receive the exact same message.
  - **Accessible `<dialog>` Echo-Stone Composer (`KeyN`):** Closed selectors for timbre (4 resonators), cadence (6 motifs + **Preview Tone** button), and Tier 1 phrase wheels (direction / subject / distance / glyph — zero free text), plus **Place Echo-Stone** and **Remove Nearest** buttons, WCAG 2.2 AA contrast (`>= 4.5:1`) via `scrim.ts`, Escape focus restore, `prefers-reduced-motion`, `forced-colors`, and `.aw-clean` auto-hide.
- **Private OPFS persistence, spatial bridge & lazy flag (`apps/web/src/echo-stones/**`, `apps/web/src/flags/echo-stones*`):**
  - `apps/web/src/echo-stones/store.ts`: private per-`RingKey` OPFS -> IndexedDB -> memory store (`arcward-echo-stones/<hash>.json`, `5 s` debounce + `pagehide` flush, non-throwing on quota/SecurityError/corrupt JSON) + non-throwing `localStorage` playback policy (`'manual'` default vs `'auto'`).
  - `apps/web/src/echo-stones/boot.ts`: coordinates `RingEchoStoneLog`, `app.spec`, `app.readLiveView()`, `app.readCurrentView?.()` (exact `AppViewSnapshot` for `timeS` & `mode`), `app.onRingChange`, `createEchoStonePlayer`, directional caption emission onto `AUDIO_SOUNDSCAPE_CUE_EVENT`, `ECHO_STONES_READY_EVENT` replay handshake, and collision-free **`KeyN`** hotkey (verified unused across `packages/input`, `packages/ui`, `apps/web`, and all `docs/tasks/*.md` specs; strictly guarded against `dialog[open]`, editable inputs, modifiers, `repeat`, and `.aw-clean`).
  - `apps/web/src/flags/echo-stones.ts` (+ `.test.ts` + `.browser.test.ts`): dynamically imports `apps/web/src/echo-stones/boot.ts` only when `?flags=echo-stones` is present (`0` bytes / `0 ms` on default pages).

## Steps

1. **PR 1/3 — DSP unit tests first (`packages/audio/src/echo-stones/echo-stones.test.ts`):**
   - Test `EchoStoneVoice` across all `4` timbres and `6` cadences: finite bounded samples (`[-1, 1]`), zero `NaN`/denormals under non-finite inputs, deterministic output for identical `(timbre, cadence, seed, patina)`, click-free stop fade, exact `0` amplitude on vacuum rings (`airDensity = 0`) and beyond `ECHO_AUDIBLE_RANGE_M`, mono pan collapse, smooth `duckGain` attack/release (`1.0 -> 0.42 -> 1.0`), and warm high-frequency darkening as `patina` increases `0 -> 1`.
   - CPU budget test: render `100` audio blocks (`128` frames each at `48 kHz`) in `< 0.10 ms` per block median (Vitest CI guard `10× = 1.0 ms` per `AGENTS.md` Rule 9, printing measured microseconds).
   - Implement `packages/audio/src/echo-stones/{types,voice,player}.ts` + additive `packages/audio/src/index.ts`.
2. **PR 2/3 — Sim unit tests first (`packages/sim/src/echo-stones/echo-stones.test.ts`):**
   - Test closed timbre/cadence/phrase validators (rejecting arbitrary strings & prototype-pollution keys), `validateEchoStonePlacement` (`12 m` reach, `35 m` protected zone across `s = 0` via `deltaPosS`, `<= 0.4 m` water depth, `600`-tick cooldown, `24`/ring cap), `computeEchoPatina`, deterministic `replayEchoStoneOps`, atomic `importSnapshot` corruption rejection, and `order: 222` auto-discovered system dormancy (`< 0.005 ms` idle, `< 0.05 ms` active 24 stones, `10×` Rule 9 CI guard).
   - Implement `packages/sim/src/echo-stones/{types,log,state,system}.ts` + additive `packages/sim/src/index.ts`.
3. **PR 3/3 — UI, persistence, spatial bridge & flag (`packages/ui`, `apps/web`):**
   - Write unit & browser tests covering OPFS/IDB/memory fallback, corrupt-JSON recovery, `pagehide` flush, async `ECHO_STONES_READY_EVENT` handshake (`boot.ts` before/after `mountUi`), default press-to-play policy (never auto-playing unless opted in), synchronized Tier 1 phrase transcript + `AUDIO_SOUNDSCAPE_CUE_EVENT` directional cue, WCAG 2.2 AA contrast (`>= 4.5:1`), Escape focus restore, `< 0.20 ms` panel update (`CLS = 0`), and `KeyN` hotkey guards.
   - Implement `packages/ui/src/panels/echo-stones/**`, additive `packages/ui/src/index.ts` & `packages/ui/src/mount.browser.test.ts`, `apps/web/src/echo-stones/**`, and `apps/web/src/flags/echo-stones.ts`.
   - Run `node tools/check/src/cli.ts`, `pnpm check`, and verify live on Cloudflare Preview behind `?flags=echo-stones` (and `?flags=audio-soundscape,echo-stones`).

## Definition of done

- All 3 PRs (`packages/audio/src/echo-stones/**`, `packages/sim/src/echo-stones/**`, `packages/ui/src/panels/echo-stones/**` + `apps/web/src/echo-stones/**` + `apps/web/src/flags/echo-stones*`) pass `node tools/check/src/cli.ts`, `pnpm check`, and all Node + Chromium Vitest tests cleanly.
- **Zero-moderation & zero-server v1 guarantee (`22-multiplayer.md` MP2):** Zero microphone capture, zero uploaded audio bytes, zero free-text transcripts, zero Cloudflare R2 buckets or manual secrets; every Echo-Stone uses closed `EchoTimbre`, `EchoCadence`, and `CairnPhrase` enums and author-tagged deterministic `EchoStoneOp` records (`author: 'local'`, zero `Date.now()`).
- **Safety & opt-in audio (`#193`, `25-audio.md`):** Defaults strictly to explicit **press-to-play** (`'manual'`), requires a user gesture before starting Web Audio, attenuates to silence on vacuum rings (`airDensity = 0`), ducks ambient wind cleanly during playback, and stops cleanly when walking out of range.
- **Performance budgets (recorded in session log):**
  - `EchoStoneVoice` render block (`128` frames @ `48 kHz`): `< 0.10 ms` median, zero per-block heap allocations (`10×` CI guard per Rule 9).
  - `echo-stones` sim system: `< 0.005 ms` idle, `< 0.05 ms` active (`24` stones, `10×` CI guard).
  - `echo-stones` UI panel update: `< 0.20 ms`, `CLS = 0`; `0` bundle bytes / `0 ms` CPU when flag is off.
- **Accessibility (`30-accessibility.md`):** WCAG 2.2 AA (`>= 4.5:1`) contrast via `scrim.ts`, directional visual cue + full Tier 1 phrase transcript for deaf/hard-of-hearing & muted players, mono pan collapse support, `prefers-reduced-motion` & `forced-colors` compliance, Escape focus restore on `<dialog>`, `.aw-clean` auto-hide, and guarded `KeyN` hotkey.
- **Strict isolation:** Zero edits to `packages/core`, `pnpm-lock.yaml`, `packages/ui/src/mount.ts`, `packages/ui/src/types.ts`, `packages/audio/src/soundscape/**`, or `packages/audio/src/chimes/**` (only an additive `'echo-stones'` entry in `packages/ui/src/mount.browser.test.ts`); verified on preview URL behind `?flags=echo-stones` (`Refs #193`).

## Out of scope

- **Live microphone recording, WebCodecs Opus encoding (`<= 128 KB`), Cloudflare R2 content-addressed storage, and automatic speech-to-text transcripts (`#193` M3 voice layer):** Deferred to M3 shared worlds (`/w/<ring>/...`) once moderation queues, per-author mute/hide/report controls (`22-multiplayer.md`), and R2 bucket provisioning are approved by Paul.
- **3D WebGPU Echo-Stone mesh & subtle surface glint pass (`packages/render`):** Deferred to a small follow-up render pass consuming `queryNearbyWorldEchoStones(...)`.
- **Closing `#193`:** This task delivers the zero-moderation procedural Echo-Stone foundation (`Refs #193`); `#193` remains open for M3 shared-world voice clips and moderation flows.
