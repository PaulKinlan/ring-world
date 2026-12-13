# Sidekick SK4 Survey Drone & Working Effects (`#4870`)

Antigravity (gemini-flash-next), 2026-12-13.

## Summary

Implemented Arcward's flying survey drone (`SK4`: *the sidekick is a small flying survey drone that lands to dig and build*, Design 39 §3 & Design 37 AI Agent Holo-Badge) strictly inside `packages/render/src/sidekick/**` behind `?flags=sidekick` (preserving all existing `#4871` files in `packages/render/src/sidekick-capture/**` untouched).

Per coordination guidance (`#5766`), `packages/render/src/sidekick/drone-pass.ts` exports `flag = 'sidekick'` and the default `RenderPassFactory` (`SidekickDronePass`), leaving `PASS_METADATA` / `worker.ts` / generated flag-table parity registration in the dedicated `#5766` follow-up once `#4870` lands.

## Concept Sketch & Silhouette (SK4)

```text
        FLIGHT (`mode: 'fly'`)                   LANDED / DIGGING (`mode: 'walk'`, `work: 'dig'`)
                 ◇                                            ◇
           ╭───╭─┴─╮───╮                                ╭───╭───╮───╮
        ╭──╯  ╔═════╗  ╰──╮                          ╭──╯  ╔═════╗  ╰──╮
        │ ╭───╢ (◉) ╟───╮ │   Split-crescent         │     ║ (◉) ║     │   Twin ski-shoes +
        ╰─╯   ╚══╦══╝   ╰─╯   vector shrouds         └─┬─╮ ╚══╦══╝ ╭─┬─┘   extended emitter
           ╲  ░  ║  ░  ╱      & sapphire lens          ╱  ░   ▼*▼   ░  ╲   + dig sparks/dust
            └────╨────┘                              └──┴───       ───┴──┘
```

- **Chassis (`modelIndex = 0`, 3 LODs):** Tapered chamfered octagonal hull + upper sensor dome + twin port/starboard split-crescent ducted thruster shrouds + cantilevered sapphire cyclops survey lens + dorsal directional spine fin (`primary`, `secondary`, `accent`, `metal`, `trim`, `glass`, `marking` material roles via `ModelPass`, zero baked colours).
- **Articulated Landing Skids (`modelIndex = 1`, 3 LODs):** Twin splayed crescent ski-shoes that retract tucked under the shroud during flight (`mode: 'fly'`) and smoothly deploy downward (`0.32 s` ease + damped touchdown dip, suppressed under `prefers-reduced-motion`) upon landing (`mode: 'walk'`).
- **Ventral Gimbal Emitter (`modelIndex = 2`, 3 LODs):** Stowed during flight; lowers into active position during landing and terraforming/survey work (`work: 'dig' | 'survey'`).
- **AI Agent Holo-Badge & Effects (`effects.ts` + `effects.wgsl`):**
  - Floating geometric diamond + halo emblem (`Design 37`, electric cyan-violet palette, HDR-clamped `<= 2.4`, WCAG `<= 0.30 Hz` gentle breath, minimum angular legibility at distance).
  - Ventral cyan thruster wash in flight, dimming softly when landed (`amber` alert pulse when `status` is `'stuck' | 'blocked'`).
  - Ballistic dig sparks, ground work focus collar, and premultiplied translucent soil/dust wisps around `workPos` strictly bounded to `work === 'dig'` (stopping cleanly to zero when `work` changes).
  - Expanding survey scan ring during `work === 'survey'` on capable tiers.

## What Changed

- `packages/render/src/sidekick/types.ts`: Constants (`SIDEKICK_FLAG`, `SIDEKICK_PASS_ORDER = 235`, `SIDEKICK_HDR_CAP = 2.4`, `SIDEKICK_PULSE_HZ = 0.30`, `SIDEKICK_MAX_DRONES = 8`), quality-tier budget table, O'Neill Option B window guard, seam-wrapping `safeSidekickDeltaS`, and flight<->landing/work track state tracking (`applySidekickTrackUpdate`, `stepSidekickTracks`).
- `packages/render/src/sidekick/model.ts`: Procedural 3-part `DecodedModel` generator (`buildSk4DroneModels`, 3 LODs each, `octEncode` octahedral normals, auto-verified outward winding mapped to `frontFace: 'cw'` via `ModelPass`).
- `packages/render/src/sidekick/pack.ts`: Zero-allocation frame packer (`packSidekickFrameInto`) populating `MODEL_INSTANCE_STRIDE` drone instances + instanced effect buffers.
- `packages/render/src/sidekick/effects.wgsl` & `effects.ts`: Dual `shader-f16` / `f32` WebGPU effects renderer with reversed-Z depth occlusion (`SK_HW_DEPTH` read-only depth + `textureLoad` depth fallback) and `sharedColorPass` coalescing.
- `packages/render/src/sidekick/drone-pass.ts` & `index.ts`: `SidekickDronePass` (`FrameHookPass` composing `ModelPass` + `SidekickEffectsRenderer`), shadow caster skip on `low`, empty-state `0`-draw fast path, `setRing` stale-drone clear, pre-`init()` buffered track preservation via `#destroyGpu()`, and full GPU resource cleanup on `destroy()`.
- `packages/render/src/sidekick/sidekick.test.ts` & `pass.browser.test.ts`: Pure-Node and WebGPU test suites.

## Quality Tier Budgets & Measurements

| Tier | Max Sparks / Drone | Max Dust / Drone | Scan Pulse | Shadow Caster | Max Draw Dist | Fade Start |
| --- | ---: | ---: | --- | --- | ---: | ---: |
| `low` (1080p laptop) | 6 | 4 | No | Off | 180 m | 135 m |
| `medium` | 14 | 10 | Yes | On | 280 m | 220 m |
| `high` (1440p hero) | 24 | 16 | Yes | On | 360 m | 280 m |
| `ultra` | 32 | 24 | Yes | On | 420 m | 340 m |

### Node Metrics (`sidekick.test.ts`, Apple Silicon M-series host)
- `env -u CI pnpm --filter @arcward/render exec vitest run --project node src/sidekick/sidekick.test.ts`: `6/6` passed (`88 ms`).
- CPU packing cost (`8` active digging drones at `high` quality across `200`-frame `measureBudget` loop): **`0.04564 ms/frame`** normalised (`~0.0057 ms` per drone, well below `0.5 ms` ceiling).
- Empty idle fast path: `0` render passes opened, `0` draws, `0` buffer writes.
- Pre-`init()` track buffering (`setSidekickState` before `init()`), ring switch clear, and double `destroy()` cleanup (`0` leaked GPU buffers) verified.

### Real-GPU Verification (`pass.browser.test.ts`, Apple Metal 3 WebGPU)
- `env -u CI pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sidekick/pass.browser.test.ts`: `2/2` passed (`99 ms`) on adapter `apple · metal-3`, `0` WebGPU validation errors.
- Compiles `shader-f16` / `f32` and `SK_HW_DEPTH` variants cleanly; verifies `?flags=sidekick` gating, `0` idle draws, live pixel output across flight (`mode: 'fly'`), landed digging (`sparks`/`dust` + badge), survey scan (`0` dig particles), cleared state (`0` pixels), and reversed-Z near-depth occlusion (`0` leaked pixels).
- **Laptop `1920x1080` (`low`, budget `<= 8 ms`):** **`0.610 ms`** normalised (`0.610 ms` raw, `factor=1.00`).
- **Hero `2560x1440` (`high`, budget `<= 12 ms`):** **`0.900 ms`** normalised (`0.900 ms` raw, `factor=1.00`).
- **`needs-gpu-check` status:** Pass-level Apple Metal 3 WebGPU rendering, reversed-Z occlusion, and `1080p`/`1440p` budgets are measured and verified above; `needs-gpu-check` stays on `#5799` for the post-`#5766` deployed preview `?flags=sidekick` full-scene visual check.
