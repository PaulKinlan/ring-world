---
id: 2026-12-15-faster-starts-calmer-audio-and-sculpted-world
date: 2026-12-15
title: "Faster starts, calmer skies and sound, smoother models, and cleaner mobile controls"
summary: "Worlds load and draw the ground much sooner, ambient sound and twilight fireflies are gentler, explorer suits and echo-stones are freshly sculpted, and mobile screens stay uncluttered."
category: performance
tryUrl: "/"
tryLabel: "Explore the ring"
highlights:
  - "Faster starts: smaller shaders and scripts, with terrain tiles building while the view wakes up"
  - "Calmer audio and skies: balanced sound levels, gentler weather, and softer twilight fireflies"
  - "Smoother 3D shapes: a refined, symmetric explorer suit and newly sculpted echo-stones"
  - "Cleaner mobile view and faster travel: tidier phone controls and quicker nearby landmark lookups"
milestone: "M4"
prs: [6515, 6518, 6536, 6539, 6546, 6554, 6556, 6557, 6559, 6565, 6567, 6570, 6571, 6573, 6574, 6580, 6581]
---

Arriving on a ring is noticeably quicker. Startup shaders and scripts are much smaller, background workers share common code instead of duplicating it, graphics pipelines prepare in parallel, and the first patch of ground begins generating as soon as the page opens. Exploring nearby ridges, shores, and monuments also feels snappier, and high-speed flight keeps water and craft motion clean without trailing artefacts.

The ring is also calmer to see and hear. Ambient soundscapes, weather, and echo-stones now sit at balanced volumes without double-playing, and twilight fireflies appear gently instead of crowding the sky. On phones, the screen stays clear of clutter while the orientation hint fades away on its own, and the audio mixer is now unified in one place.

Up close, the world has richer shapes too: the explorer suit has smoother, symmetric geometry, echo-stones are freshly sculpted monoliths instead of faceted blocks, and regional water houses, ridge relays, and flood courts now share cohesive architecture.
