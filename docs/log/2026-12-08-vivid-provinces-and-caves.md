# 2026-12-08: vivid provinces and caves (Claude, Fable 5.2)

- Paul said the sketch 02 concepts were bland and plain and asked for wider range and more vibrancy. Reworked `assets/concepts/world-from-the-ground/`: ten provinces with their own landforms (dome forest, stone needles, stepped banded mesas, mirror water, glowing liquid, flower drifts, sharp dunes), a second accent colour and tinted mist per province, and a default ring and time of day per province. Rules and the theme table are in `docs/design/15-province-themes.md`.
- Paul said the world needs caves. Added `docs/design/16-caves-and-underground.md` and concept sketch 03, `assets/concepts/under-the-ground/` (root halls, ember tubes, blue hollows, crystal undercroft with a starwell: a window in the foundation onto space).
- Sketch trick worth knowing: tall features are kept off the camera's drift line in the shader, so the JavaScript ground-height copy does not need them.
- Rough edges left in: step lines on the needles, blurry near ground at height, glowing growth reads as flat patches, Stillwater pans shows little land. Checked only in headless Chrome with software rendering.
