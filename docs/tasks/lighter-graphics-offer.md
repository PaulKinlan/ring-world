---
id: lighter-graphics-offer
title: "Detect a slow frame rate and offer lighter graphics"
milestone: M1.5
wave: 7
package: apps/web
owns:
  - apps/web/src/perf-offer/**
depends_on: [mobile-quality-tier]
critical_path: false
size: S
design: [08-performance-and-observability.md, 34-rendering-pipeline.md]
---

Issue: #4569. Found by the M1 MacBook performance audit
(`docs/log/2026-12-10-lighter-graphics-offer.md`).

## Goal

A laptop with a mouse or trackpad starts on `high` whatever its GPU is. When that is too
heavy for the machine, the game stays slow and nothing tells the player that Options has a
Low setting. Watch the frame rate; when it stays low on `high`, offer lighter graphics on a
small card, switch at once if the player says yes, and remember the answer.

## Consumes

- `FRAME_INTERVAL_METRIC` (`render.interval`) histogram windows from the render worker,
  through an obs sink on `App.hub` (as `apps/web/src/mobile/quality/tier.ts` does).
- `App.quality`, `App.setQuality`, `App.onQualityChange`, `App.backingSize`.
- `refreshFromIntervals` from `apps/web/src/mobile/quality/tier.ts`.

## Produces

- `apps/web/src/perf-offer/detector.ts`: `createSlowFrameDetector(opts)`, pure.
- `apps/web/src/perf-offer/memory.ts`: `loadOfferMemory`, `saveOfferMemory`,
  `rememberedStartQuality`; localStorage key `arcward.lighter-graphics.v1`.
- `apps/web/src/perf-offer/card.ts`: `showOfferCard(doc, handlers)`.
- `apps/web/src/perf-offer/offer.ts`: `configureOffer`, `applyOffer`.
- Flag `lighter-graphics-offer` (`apps/web/src/flags/lighter-graphics-offer.ts`), on by
  default; `?flags=no-lighter-graphics-offer` turns it off.
- obs event `quality.offer` with `action`: `shown`, `accepted`, `kept`, `remembered`; the
  first three carry `fps`, `p50`, `p95`, the backing size `w` and `h`, and `cores`.

## Steps

1. The detector, with tests on window traces (steady 60, steady 30, slow boot, a third of
   frames late, a hidden tab, 120 Hz and 30 Hz screens).
2. The memory, with tests on malformed and expired values.
3. The card and the wiring, with a browser test on a stand-in app.
4. The flag file; opt the skeleton plumbing test out of it.

## Definition of done

- On `high`, about 15 s under 45 frames a second (on a 60 Hz screen) shows the card once;
  boot, pauses and hidden tabs never do.
- "Use lighter graphics" switches to `low` without a reload and later visits start at `low`
  unless the link carries `?q=`. "Keep current graphics" keeps the card away for 30 days.
- Low or High picked in Options is remembered the same way.
- Never shown on `low`, or with `?q=`, `?scale=fixed` or `?bench=` in the link.
- The card takes no focus and does not block the game; its clicks and keys do not reach
  the game's listeners.
- Switched on in the skeleton by default and checked on the preview URL.

## Out of scope

- Choosing the start tier from the GPU before the first frame, pixel budgets for very
  high-resolution screens and frame pacing on 120 Hz screens: separate issues listed in
  the log.
- Any change to the render worker or to `packages/core`.
