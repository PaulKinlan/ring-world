# 42. HDR sky (idea W1)

Status: **proposed design, nothing built.** Idea W1 of
`docs/reviews/2026-12-11-gap-audit-and-ideas.md`. Paul chose it as the first web platform
idea to design (`docs/decisions/2026-12-11-hdr-sky-designed-first.md`). Written by Claude
Code (Fable 5.2) on 2026-12-11. When it is built is in
`docs/plan/2026-12-11-ideas-schedule.md`.

## What the player gets

On a screen that can show high dynamic range, the star is truly brighter than the white of
the HUD. The lit side of the arch glows at night, sun glitter on water sparkles, and at the
end of an eclipse the diamond ring dazzles for a moment. On a standard screen nothing
changes: the picture is the same, pixel for pixel, as today.

## Approach: today's picture, plus headroom for highlights

Three ways were considered.

| Approach | What it is | Why or why not |
| --- | --- | --- |
| **A. Standard picture plus a highlight gain (chosen)** | Run today's tone map and grade unchanged. Then multiply only the pixels whose scene light is far above white by a gain, up to a headroom `H`. With `H = 1` the output is exactly today's | The graded look Paul accepted (`2026-12-09-look-physically-based-with-grade`) is untouched for everything that is not a highlight. Easy to test: `H = 1` must match today's bytes. One small change to one shader |
| B. A second, HDR tone curve | Replace the filmic curve with one whose top is `H` instead of 1 | Every mid-tone and shadow shifts a little, so the whole look has to be graded and checked twice, on two kinds of screen, for ever |
| C. Hand the scene to the screen untouched | Present linear scene light and let the display's own tone mapping do the work | Looks different on every screen and throws away the grade |

A is chosen because it cannot change the standard picture and it keeps one grade.

## How it works

### Finding out whether the screen can do it

- The page (main thread) asks `matchMedia('(dynamic-range: high)')` and listens for changes,
  because a window can be dragged from an HDR screen to a standard one. A worker cannot ask
  this, so the answer travels to the render worker on the existing settings message as one
  new optional field (task `contract-hdr-output`).
- The render worker configures the canvas with `format: 'rgba16float'`,
  `colorSpace: 'display-p3'` and `toneMapping: { mode: 'extended' }`, then reads the
  configuration back. If the browser did not keep `extended`, it falls back to today's
  configuration. Today `CanvasOutput` (`packages/render/src/frame/output.ts`) configures only
  `format` and `alphaMode`.
  As built (`render-hdr-output`): `CanvasOutput.setOutputRange` does this, and the
  renderer applies it only at the top of a frame. A canvas texture holds values encoded in
  its colour space, so above 1 the sRGB curve simply continues (4 times white is written as
  1.825); `packages/render/src/hdr/encode.wgsl` is that encoding. Extended needs the post
  pass: the M1 fallback tone map only writes the standard encoding.
- Chrome does not tell a page how much headroom a screen has. The proposal to expose it
  (HDR headroom on `ScreenDetailed`) was still being discussed on the W3C lists in November
  2025 and was not confirmed as shipped when this was written. So the design uses a fixed,
  modest headroom and a player setting, and lets the screen clip what it cannot show.

### The highlight gain

After the existing exposure, filmic curve and grade have produced the standard colour `s`
(still linear, before display encoding), the shader computes a gain from the exposed scene
luminance `L` (the value that went into the filmic curve, where 1.0 is the scene white
point):

```
t    = smoothstep(stopsStart, stopsFull, log2(max(L, 1e-4)))   // default 1.0 and 4.0 stops over white
gain = 1 + (H - 1) * t * areaLimit * flashLimit
out  = encode(s * gain)
```

- Below one stop over white `t` is 0, so mid-tones, shadows, skin of the land and the HUD's
  neighbours are exactly as today. Only the star's disc, its corona at eclipse, specular
  glitter, the lit arch against a night sky, lightning and the bloom around them reach the
  gain.
- `H` is the headroom, as a multiple of standard white. Default 2.5, range 1 to 4, exposed as
  a named art dial (`hdrHeadroom`) in the same way as haze, arch brightness and bloom
  (decision 0011) and as a player setting.
  As built (`contract-hdr-output`): the four art dial lanes were full, so the dial is the
  fourth lane of the `exposure` uniform (`EXPOSURE_LANE.hdrHeadroom`), which was unused.
  Old writers leave 0 there; the shader reads anything at or below 1 as off. The page sends
  `outputRange` and `hdrHeadroom` on the `init` and `setQuality` messages.
- Gain is applied to linear colour, so hue does not shift. Colours stay inside the sRGB
  gamut for now, carried in the P3 container. Using the wider gamut for province palettes
  is a later, separate dial (choice H4).
- Encoding uses the display curve the canvas colour space expects, extended above 1. Step
  one of `render-hdr-output` proves this with a test pattern before anything else is built,
  because a mistake here would brighten or darken the whole picture.
  As built (`render-hdr-tonemap`): overrides `TM_HDR` and `TM_EXTENDED`; `L` is the luminance
  going into the tone curve and the gain multiplies the colour coming out of it. The area
  and flash limits are one number, sent in the tone map parameters, that falls at 2 per
  second and rises at 1 per second and starts at 0, so turning HDR on fades in. Lightning
  does not yet tell the limit when it fires.
  As built (`web-hdr-sky`): the setting is its own stored value (`arcward.hdr-sky.v1`),
  the row is added to the Options drawer from `apps/web/src/hdr-sky`, and
  `?flags=hdr-test-pattern` shows the test pattern on the deployed site.

### Comfort and the flashing limit

Design 30 caps flashing at three per second and enforces it in the renderer. HDR makes a
flash stronger, so:

- `flashLimit`: while the existing flash limiter is holding a frame back, the gain is
  forced to 1. A flash is never brighter in HDR than it is today. With "soften flashes" on,
  the gain is also 1 for two seconds after any flash.
- `areaLimit`: headroom is for small things. If more than about a tenth of the screen would
  be boosted (staring into the star through thin cloud), the gain eases down to 1 over
  half a second. The luminance histogram that drives auto exposure already has this number.
- The change in gain between frames is rate limited, so headroom never pulses.
- The flash test scene in the benchmark set runs once more with HDR on and measures the
  boosted signal.

### What stays standard

- Low quality level: never HDR. The other levels: automatic when the screen can do it.
- Photo mode, postcards, clips, link preview images and benchmark baselines are captured
  from the standard picture (`H = 1`, 8-bit target). A shared postcard must look right on
  any screen (choice H3).
- Phones: off until someone has checked Chrome on an HDR phone. Desktop first.
- The HUD is HTML above the canvas and stays at standard white. Next to a 2.5 times
  brighter star it will look a little dimmer; the check below includes judging this.

### Cost

A 16-bit float canvas is twice the memory traffic of today's 8-bit one for the final
target and its presentation. Budget: no more than 0.2 ms extra on the hero GPU and 0.3 ms
on the laptop reference at 1440p, measured by `render-hdr-tonemap`. If a level cannot
afford it, that level stays standard.

## What it builds on (checked on `main` at `4ae639e`)

- `packages/render/src/frame/output.ts`: the one place the canvas is configured.
- `packages/render/src/post/tonemap.wgsl` and `tonemap.ts`: exposure, Hill ACES fit, grade,
  display encoding (`GAMMA_ENCODE`), with pipeline overrides for optional parts. The gain is
  one more override (`TM_HDR`), off by default.
- `packages/render/src/post/exposure.ts`: the luminance histogram.
- `packages/core/src/quality.ts` and `frame-uniforms.ts`: quality levels and art dials.
- No code today mentions `toneMapping` or `dynamic-range`.

## Limits and risks

- **No agent can see it.** Headless Chrome has no HDR screen. Agents can prove that `H = 1`
  matches today, that the gain maths is right and that the canvas is configured, but only a
  person at an HDR screen can say it looks good. The check is a workbench page with a test
  pattern, three scenes (star at noon, arch at night, end of an eclipse) and an on/off
  toggle. Paul or a tester looks once before it goes on by default.
- A screen in "HDR" mode with little real headroom (many office monitors) shows almost no
  difference. That is acceptable: nothing gets worse.
- Operating systems dim standard content when HDR content is on screen on some laptops.
  Part of the by-eye check.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| H1 | On by default on HDR screens, or an option the player turns on? | Flag first; on by default at Medium and above once Paul has looked at it on an HDR screen |
| H2 | Default headroom | 2.5 times white, player slider 1 to 4 |
| H3 | Photos and clips in HDR? | No. Captures stay standard so they look right everywhere |
| H4 | Use the wider colour gamut for palettes | Later, as its own dial |

## Flag and tasks

Flag: `?flags=hdr-sky`. Four tasks, one issue each.

| Task | Package | Size | What |
| --- | --- | --- | --- |
| `contract-hdr-output` | `packages/core` | S | Optional output range field on the render settings message; `hdrHeadroom` dial |
| `render-hdr-output` | `packages/render` | M | Canvas configuration, read-back, fallback, live switch, test pattern |
| `render-hdr-tonemap` | `packages/render` | M | The gain, limits, `H = 1` identity test, cost numbers |
| `web-hdr-sky` | `apps/web` | S | Detection, setting, flag, captures stay standard, by-eye check page |

## Sources

- [New in WebGPU (Chrome 129): HDR support with canvas tone mapping mode](https://developer.chrome.com/blog/new-in-webgpu-129)
- [Adding support for HDR headroom in ScreenDetailed (W3C colorweb list, 2025)](https://lists.w3.org/Archives/Public/public-colorweb/2025Jun/0000.html)

Search summaries of these pages were read on 2026-12-11; the builder should read the pages
and the current WebGPU specification text for canvas configuration before starting.
