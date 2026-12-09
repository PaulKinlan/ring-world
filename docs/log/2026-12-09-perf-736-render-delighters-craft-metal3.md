# 2026-12-09 — Metal 3 optimization and hardening for `SkyDelightersPass` and `CraftPass` (`#736`)

- **Tool & model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/perf-736-render-delighters-craft-metal3` (from `origin/main` at `46dd4bba`)
- **Ref:** `Refs #736`
- **Conflict guard:** `packages/render/src/craft/pass.browser.test.ts` intentionally left untouched (owned by open PR `#2106`). Zero edits to `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`.

## Changes made

1. **`packages/render/src/sky-delighters/delighters.wgsl`**
   - `evalSisterQuad`: gated `exp(-ringD2 / lineW2)` on `ringD2 < lineW2 * 16.0` and `exp(-starR2 / starDenom)` on `starR2 < starDenom * 16.0` (`exp(-16) = 1.1e-7`, strictly below fp16 precision), and skipped `atan2`/`cos(theta - q.c.w)` when `hairline <= 0.0`.
   - `evalMeteorQuad`: gated `exp(-perp2 / w2)` on `perp2 < w2 * 16.0` and skipped `length(headVec)` + `exp` when `headD2 >= headW2 * 16.0`.
   - `evalCoronaQuad`: gated `exp(-limbT2)` on `limbT2 < 16.0` and bypassed `acos(cosJewel)` + `exp` outside `cosJewel > 1.0 - 0.5 * jMax * jMax` (`jMax = min(jewelW * 4.0, 3.0)`).
2. **`packages/render/src/sky-delighters/pass.ts`**
   - Preallocated `#meteorRectTmp` and replaced the isotropic circular cone bound for meteor arcs with a 3-point capsule union (`s0`, `sMid`, `s2` with sagitta-padded radius `rCap = 0.032 + 0.125 * halfArc * halfArc` and full-cone fallback when any sub-cone covers `[-1, 1]^2`), cutting overdraw area on long grazing streaks.
   - Added defensive guards: `!ring || typeof ring !== 'object'` in `init()` and `setRing()`, `!ctx?.view` in `encode()`, and `typeof ov?.sunVisible === 'number' && Number.isFinite(ov.sunVisible)` in `encode()`.
3. **`packages/render/src/craft/craft.wgsl`**
   - `evalEnergyBar`: added an early return `vec4<f32>(0.0)` when `ax >= halfSpan + aa || abs(dy) >= halfThick + aa * 0.7` before evaluating fill/tick math.
   - `fsFrame` (`flycycle` and `ship`): gated `centerPip` on `ax < 0.0032` and `attPip` on `ax < 0.0034`.
4. **`packages/render/src/craft/pass.ts`**
   - Added defensive guards: reset telemetry cleanly when `!src || typeof src !== 'object' || Array.isArray(src)` in `copyCraftTelemetry()`, validate iterability in `setExternalModelTiers()`, and clear `#lastDrawnFrameVerts`, `#lastDrawnTrails`, `#lastCoalesced`, and `#lastExternalModelReplaced` on non-finite/non-positive `ctx.width` or `ctx.height` in `encode()`.
5. **`packages/render/src/sky-delighters/pass.test.ts` & `packages/render/src/craft/craft.test.ts`**
   - Added unit tests asserting WGSL early-out gates, defensive null/NaN guards, and tight capsule NDC bounds on active meteors.

## Apple Metal 3 measurements (`--headless`, WebGPU timestamp queries)

Measured via rotated interleaved multi-draw pass (`12` frames × `6` reps = `72` samples per variant, `A_main` = `origin/main`, `B_branch` = workspace files, `A2_dup_ctrl` = duplicate `origin/main` control) plus last-frame `rgba16float` readback parity:

| Pass / Scene | Resolution | `A_main` med (p10) ms | `B_branch` med (p10) ms | `A2_dup_ctrl` delta | Parity (`litPx` / total) |
| --- | --- | --- | --- | --- | --- |
| `SkyDelightersPass` (sister + meteor + storm + corona) | `1920x1080` | `0.1678` (`0.1399`) | `0.1593` (`0.1328`) (**`-5.11%`**) | `+0.03%` | `2,073,600 / 2,073,600`, `litChan=551` (`maxUlp=5`, `maxAbs=1.95e-3`) |
| `SkyDelightersPass` (sister + meteor + storm + corona) | `2560x1440` | `0.2448` (`0.2444`) | `0.2327` (`0.2320`) (**`-4.95%`**) | `-0.02%` | `3,686,400 / 3,686,400`, `litChan=1452` (`maxUlp=6`, `maxAbs=1.95e-3`) |
| `CraftPass` `flycycle` (`fVerts=6`, `trails=24`) | `1920x1080` | `0.0416` (`0.0413`) | `0.0408` (`0.0405`) (**`-1.80%`**) | `+0.10%` | `2,073,600 / 2,073,600`, **`litChan=0`** (`0` ULP bit-exact) |
| `CraftPass` `flycycle` (`fVerts=6`, `trails=24`) | `2560x1440` | `0.0722` (`0.0719`) | `0.0705` (`0.0702`) (**`-2.37%`**) | `+0.00%` | `3,686,400 / 3,686,400`, **`litChan=0`** (`0` ULP bit-exact) |
| `CraftPass` `ship` (`fVerts=24`, `trails=36`) | `2560x1440` | `0.1428` (`0.1424`) | `0.1410` (`0.1403`) (**`-1.31%`**) | `+0.26%` | `3,686,400 / 3,686,400`, **`litChan=0`** (`0` ULP bit-exact) |

- **Parity note:** `CraftPass` has `0` differing half-float channels (`0` ULP bit-exact) across all scenes. `SkyDelightersPass` has minor fp16 edge-pixel differences (`litChan=551` at `1080p`, `litChan=1452` at `1440p`, `maxUlp=5..6`, `maxAbs=1.95e-3`, `0` uncaptured GPU errors) caused by slightly shifted barycentric `in.ray` interpolation across the tighter 3-point capsule meteor quad (`width >= 0.00055 rad`).

## Browser GPU tests (Apple Metal 3, post-final-code-edit)

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky-delighters/pass.browser.test.ts src/craft/pass.browser.test.ts`: `2/2` files, `6/6` tests passed (`2.04s`).
