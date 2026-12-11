# 41. WebXR: is it feasible, and what would it take?

Status: **feasibility study, nothing is planned or built.** Asked by Paul on 2026-12-11
after someone asked him whether Arcward works in WebXR. Paul chose to wait and watch
(decision `2026-12-11-webxr-wait-and-watch`): phase 0 only, revisit when Chrome turns the
binding on by default or after M3. Until this study, `26-input-and-devices.md`
listed VR as "not planned" and `00-vision.md` as "not ruled out; not designed for yet".

## Verdict

**Arcward does not work in WebXR today, and it cannot be switched on cheaply. It is
feasible later, as a separate render mode, and the limiting factors are outside the repo
as much as inside it.**

1. **The platform is not ready in Chrome.** Arcward is raw WebGPU only, so it can only
   enter a headset through the WebXR/WebGPU binding (`XRGPUBinding`). There is no WebGL
   fallback to lean on. That binding is on by default in exactly one browser today, and it
   is not our first browser.
2. **WebXR is a main-thread API.** Our renderer lives in a worker. A headset session
   needs the renderer and its GPU device on the page's main thread.
3. **The frame is built for one eye at 60 fps.** A headset needs two eyes, about four
   times the pixels, at 72 to 120 Hz, without the temporal tricks we use to afford the
   look. Standalone headsets have a phone-class GPU.

None of the three is a dead end. Together they make it a milestone-sized piece of work
with its own quality tier, not a flag.

## Where the platform stands (checked 2026-12-11)

| Where | WebXR | WebGPU inside a WebXR session | Source |
| --- | --- | --- | --- |
| Safari on visionOS (Vision Pro) | Yes, `immersive-vr`, since Safari 18 / visionOS 2 | **Yes, on by default since Safari 26.2** (December 2025) | Apple's Safari 26.2 release notes; WebKit blog |
| Quest Browser | Yes | "Added WebGPU in WebXR" in Browser 156 (13 November 2026). Through Browser 154 it needed experimental flags. Whether 156 is on for everyone is **not confirmed** | Meta's browser release notes; a community test on Quest 3 |
| Chrome on Android XR (Galaxy XR) | Yes | Behind two flags: `#webxr-webgpu-binding` and `#webxr-projection-layers` | Google's XR Blocks manual |
| Chrome on desktop (PC VR) | Yes | Not by default: `XRGPUBinding` was undefined in Chrome 153 (September 2026). Chrome Platform Status lists "WebXR/WebGPU integration" as "No active development" with no ship milestone (entry updated 2026-10-26) | PlayCanvas docs PR 1240; chromestatus.com |
| Firefox | Removed | No | secondary sources |

The specification is an Immersive Web **Editor's Draft**, so names can still change.

What the draft requires (read from its source, `immersive-web/WebXR-WebGPU-Binding`):

- Ask for the session with the `webgpu` feature, and create the device from
  `requestAdapter({ xrCompatible: true })`.
- `XRGPUBinding.createProjectionLayer({ colorFormat, depthStencilFormat? })` hands back one
  **texture array, one layer per eye**, each at the recommended per-eye size. There is no
  WebGL-style side-by-side framebuffer and WebGPU has no multiview, so each eye is its own
  set of render passes.
- Projection matrices come with a 0 to 1 depth range.
- WebGL layers cannot be mixed into a WebGPU session.
- Every interface is `Exposed=Window`: **none of it exists in a worker.** The same is
  true of the whole WebXR Device API; the request to allow it (immersive-web/webxr issue
  1102, "OffscreenCanvas in a Worker support for webxr") is still open.
- Extras exist in the draft for foveation and "space warp" (the app supplies motion
  vectors and depth, and the headset synthesises every other frame). Quest has shipped
  both experimentally for WebGPU during 2026.

So the awkward fact for a Chrome-first project: **the one place this works out of the box
is Safari on Vision Pro.** Paul's position is that Safari gets no special work that costs
functionality. That position and this table are in tension, which is the main reason the
recommendation below is to wait.

## What our code needs

Checked against `main` at `193c272`.

### 1. Threads (the biggest structural change)

`docs/design/14-threads-and-workers.md` gives the render worker the canvas, the device and
the frame loop. `XRSession`, `XRFrame`, `XRGPUBinding` and the session's own
`requestAnimationFrame` exist only on the main thread, and a `GPUDevice` cannot be handed
between threads. So in a headset:

- the renderer runs on the **main thread**, with a second device made `xrCompatible`
  (`packages/render/src/device/device.ts` asks only for `powerPreference` today);
- every loaded resource (terrain tiles, textures, pipelines) is created again on that
  device, which means entering VR is a reload of the render side, not a toggle;
- the main thread's 2 ms budget (`FRAME_BUDGET_MS.mainThread`) no longer holds in that
  mode: render CPU (3 ms budget) lands on it.

What helps: `Renderer` (`packages/render/src/frame/renderer.ts`) already takes an
`HTMLCanvasElement`, or no canvas at all with a `size`, and 14 already names "run the same
renderer on the main thread" as the fallback where worker WebGPU is missing. The sim,
worldgen pool and audio stay in their workers untouched. What is missing is a third
output kind (the XR layer's texture views) and a driver that replaces
`packages/render/src/worker.ts` (which owns the `requestAnimationFrame` loop and reads the
view and input snapshots).

### 2. Two eyes

The frame is single-view by contract:

- `FrameUniforms` (`packages/core/src/frame-uniforms.ts`) holds one `viewProj`,
  `invViewProj`, `prevViewProj`, `jitter`, `viewport`. `FrameContext`
  (`packages/core/src/render-pass.ts`) holds one `colorView`, one `depthView`, one `view`.
- 162 pass folders read that block. Most are view-dependent only through it, which is
  good: running the pass list twice with a different uniform buffer and targets per eye
  is mechanical. Compute at `PASS_ORDER.prepare` and the shadow maps are per frame, not
  per eye, and should run once.
- **Temporal state is per eye.** The `history` target, last frame's matrices, jitter
  sequence and exposure history must exist twice, or TAA will smear one eye into the
  other. `hifi-targets.ts` owns these today as single slots.
- **Conventions differ.** We draw reversed-Z (`depthCompare: 'greater'`, clear to 0) in a
  left-handed view. WebXR gives right-handed views and forward 0 to 1 depth. We build our
  own projection from each eye's field of view and pose rather than use the supplied
  matrix; if we want the headset to reproject with our depth, the depth we hand over
  must be converted, or we hand over none.
- Camera-relative drawing with a floating origin (`frame/view.ts`) suits head tracking
  well: the eye offsets are centimetres on top of an origin that is already at the head.

Shared-contract changes (`FrameContext`, `FrameUniforms`) go through `contract` pull
requests, so this cannot be done inside one task's folder.

### 3. Frame time

| | Flat today | Headset |
| --- | --- | --- |
| Target rate | 60 fps (16.6 ms), half-rate pacing above 83 Hz (`frame/pacing.ts`) | 72, 90 or 120 Hz (13.9, 11.1, 8.3 ms). Missing it is felt in the stomach, not seen as a stutter |
| Pixels | 1080p laptop tier (2.1 M), 1440p hero tier (3.7 M), with dynamic resolution and upscaling | Two eyes at roughly 1,700 to 2,100 px square each: 6 to 9 M before foveation |
| GPU budget | 8 ms laptop, 12 ms hero (`packages/core/src/budgets.ts`) | About 6 to 9 ms for both eyes |
| Known state | M1 closed with open perf issues; M1 MacBook sluggishness audit (2026-12-10) | Not measured |

Rough arithmetic, not a measurement: three to four times the pixels in about two thirds of
the time is a five-fold gap on the same GPU. What that means per device:

- **PC VR on a gaming GPU:** plausible on a cut-down tier (below today's `low`), with
  per-eye dynamic resolution and no TAA upscaling at first.
- **Vision Pro (M2 or M5):** the same class of GPU as the MacBooks we already struggle
  on, driving far more pixels. Plausible only on a dedicated XR tier with foveation, and
  only once the flat game is comfortable on M-series laptops.
- **Standalone Quest:** phone-class GPU. The hi-fi pipeline (GTAO, reflections,
  volumetric clouds, TAA) will not fit. It would need a forward, mostly-unlit-atmosphere
  "XR lite" look, which is a second art target, against the visual bar decision.

The four-tier quality system and the internal pixel budget (decisions of 2026-12-10) are
the right levers; XR would add a fifth, fixed tier of its own rather than auto-stepping
mid-session, because a resolution change is visible in a headset.

### 4. The HUD and menus

All UI is HTML over the canvas (`packages/ui`, 05). **Nothing in the DOM is visible in an
immersive VR session.** The HUD, options, atlas, build and dig panels would each need an
in-world form. The intended route already exists in the design: HTML-in-canvas (decision
`2026-12-07-ui-html-in-canvas`), drawn onto a quad in the world. Quest Browser 154 added
experimental HTML-in-canvas hit testing in WebXR, so the platform is heading there, but
it is experimental everywhere. This is as large as the rendering work and is easy to
forget.

### 5. Input

`packages/input` is "actions, not keys" with a binding table per device (26), which is the
right shape. A headset adds one device type:

- **Controllers** (Quest, PC VR): each `XRInputSource` carries a `Gamepad` with the
  `xr-standard` mapping. That maps onto the existing gamepad bindings (`gamepad.ts`) with
  a new table: left stick move, right stick snap turn, trigger survey or place, grip
  glide.
- **Vision Pro has no controllers by default.** Input is gaze and pinch
  (`transient-pointer`) and optional hand tracking. Walking a world with pinches needs a
  designed scheme (pinch-and-hold to walk toward the gaze point, teleport arcs), not a
  binding table. Whether a paired game controller is readable inside a visionOS
  immersive session was **not checked**.
- **Look comes from the head pose**, not from the input snapshot. Today the render worker
  applies the newest mouse look on top of the sim's view just before drawing
  (`frame/view.ts`, T3 in 14). In XR the head pose replaces pitch and roll entirely and
  adds to yaw; the sim needs the head yaw for "forward".
- Pointer lock, `unadjustedMovement` and keyboard guards do not apply.

### 6. Comfort

The game is first person only (decision `2026-12-08-first-person-camera`) with running,
a glider at 10 to 25 m/s, a debug fly camera, craft and fast rides. First person is the
right camera for VR; smooth artificial movement is the classic cause of sickness. 30
already plans a comfort vignette, snap turning and `prefers-reduced-motion`. XR would
need them on by default, plus:

- no camera smoothing, bob, roll or FOV change that the head did not make;
- snap turn by default, vignette tied to speed and angular velocity;
- the glider and craft with a fixed cockpit or wing frame in view (a stable reference),
  horizon-locked by default;
- rides (13) as fades or a windowed view, never the compressed streak;
- seated play as the default.

The pay-off is real, and it is the reason to keep the door open: the arch overhead with
head tracking, at true scale, is what this game is for. One caution for expectations:
stereo depth stops being perceptible past a few hundred metres, so the ring's size reads
through head motion, field of view and the horizon curving up, not through stereo.

### 7. Things that do not change

Sim, worldgen, climate, water queries, addresses, multiplayer transport, audio (spatial
audio would want the head pose, a small addition), `SharedArrayBuffer` isolation headers.
Cross-origin isolation and WebXR do not conflict.

## Risks

| Risk | Why it matters |
| --- | --- |
| Chrome ships the binding late, or changes it | Chrome is our first browser; the spec is a draft and the status entry shows no active work |
| Nobody can test it | Agents here have no headset, and Meta's emulator (IWER) has no `XRGPUBinding` (open issue 21). Every XR change would need Paul, or a tester, wearing a device |
| A second frame path | A main-thread, two-eye path that 162 passes must keep working in, with no automated check, will rot unless it is exercised |
| Performance debt doubles | The flat game is not yet comfortably inside budget on M-series laptops; XR multiplies the same costs by five |
| The HUD | No DOM in VR; depends on an experimental API or a second UI |
| Comfort | A bad first VR minute is worse than no VR mode |
| Safari gaps | Whether Arcward runs in Safari at all (flat) has not been checked; the Vision Pro route starts there |

## A phased plan, if and when Paul wants it

Each phase stops with something to look at and a decision. None is scheduled.

**Phase 0: keep the door open (free, starts now).** Record this study. When the render
contracts are next touched for other reasons, prefer shapes that do not assume one view
(for example, temporal targets owned per view). Watch three signals: `XRGPUBinding` on by
default in Chrome; Quest Browser's WebGPU-in-WebXR out of experimental; WebXR in workers.

**Phase 1: look-around spike (about one task, needs a headset for the check).** A
standalone page under `demos/`, not the app. Main-thread `xrCompatible` device, the sky and
arch plus low-detail terrain only, one render per eye into an `XRGPUBinding` projection
layer, head look only, no movement, no HUD. Feature-detected: without the binding it says
so and stops. It answers three questions with numbers: does the binding behave as the
draft says on each device, what does one eye cost, and does the scale land. Throwaway
code.

**Phase 2: stereo in the real renderer, flat-testable.** `contract` change so a frame can
carry N views (per-view uniforms, targets and temporal history). Prove it without a
headset by drawing two eyes side by side on the flat canvas behind `?flags=stereo`, with a
browser test. This is the part agents can build and check.

**Phase 3: XR session mode behind `?flags=xr`.** Main-thread XR driver, device and
resource re-creation on entry, head pose into the view and the sim, a fixed XR quality
tier, controller bindings, the comfort defaults, and a minimal in-world HUD (compass and
survey readout only).

**Phase 4: make it good.** Foveation and space warp where offered, the full HUD through
HTML-in-canvas, Vision Pro's gaze-and-pinch movement, glider and craft comfort frames,
spatial audio from the head pose. Only then a public "Enter VR" button.

## Sources

- Apple, Safari 26.2 release notes: https://developer.apple.com/documentation/safari-release-notes/safari-26_2-release-notes
- WebKit, features in Safari 26.2: https://webkit.org/blog/17640/webkit-features-for-safari-26-2/
- Meta, Quest Browser release notes: https://developers.meta.com/horizon/documentation/web/browser-release-notes/
- WebXR/WebGPU Binding draft and explainer: https://github.com/immersive-web/WebXR-WebGPU-Binding
- WebXR in workers, open issue: https://github.com/immersive-web/webxr/issues/1102
- Chrome Platform Status, "WebXR/WebGPU integration": https://chromestatus.com/feature/5077077997649920
- Google XR Blocks manual, WebGPU: https://xrblocks.github.io/docs/manual/WebGPU/
- PlayCanvas docs PR 1240 (Chrome 153 has no `XRGPUBinding`): https://github.com/playcanvas/developer-site/pull/1240
- Community Quest 3 test: https://github.com/Mandalorian007/quest-webgpu-webxr-experiment
- IWER emulator, missing `XRGPUBinding`: https://github.com/meta-quest/immersive-web-emulation-runtime/issues/21
