# Demos

- [`m1-stand-on-the-ring`](m1-stand-on-the-ring/README.md): the scale prototype (milestone
  M1). Stand on each ring preset at arcward.app; Paul chose the small ring as the first ring a
  player sees.
- [`proof-of-look`](proof-of-look/README.md): the visual target for M1.5.
- [`mobile-first-slice`](mobile-first-slice/README.md): touch controls and phone layout on
  arcward.app (decision `2026-12-08-mobile-first-slice`).
- [`models`](models/README.md): instanced 3D procedural ruins, stations, and craft (`?flags=models`
  and `?flags=models,craft`, M2–M6 model pipeline metrics and links).
- [`m2-m6-showcase`](m2-m6-showcase/README.md): unified M2–M6 interactive feature showcase with
  curated `?flags=*` bundles, Apple Metal 3 & WAT/WASM verified numbers, runtime hotkeys, and
  all 6 package `/wb/` workbenches.
- [`flycycle-garage`](flycycle-garage/README.md): craft thrust, boost heat and
  gravity envelopes compared across ring classes.
- [`flight-and-boost-lab`](flight-and-boost-lab/README.md): Foot/Suit, Arcward Flycycle, and
  Pulse-Boost Ship cockpit telemetry, Mach slipstream shocks, Coriolis `delta-g`, and trial split
  envelopes compared across ring classes (`#2329`).
- [`terminator-weather-lab`](terminator-weather-lab/README.md): a small WebAssembly kernel for
  temperature drop and storm shear at the shadow-square terminator, checked against TypeScript.
- [`html-in-canvas-route`](html-in-canvas-route/README.md): which HTML-in-canvas route reaches
  the render worker's GPU device and what it costs (W4, #4897).
- [`wasm-and-audio-lab`](wasm-and-audio-lab/README.md): every WebAssembly kernel against its
  size budget and TypeScript parity, plus generated sound with no audio files.

Each demo lives in its own folder, runs by itself, and has a README with:
the question it answers, how to run it, and what we learned.
