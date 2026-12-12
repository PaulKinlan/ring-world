# 2026-12-12 Arch telescope: sharper, deeper picture

Thread "Build the arch telescope". Paul: "It is soooo slow, and I was expecting to be able to see the other side of the map and it looks like it just upscaled some pixels".

Measurements (amber-hollow, Node, cloud container):

| What | Before | After |
| --- | --- | --- |
| Texels across the eyepiece | 33 to 61 | about 200 (98 close in, carved) |
| Deepest field at the far side | 33 km (200×) | about 1 km (about 50,000×) |
| Picture cost | 0.4 to 19 ms (main thread, then worker) | 26 to 115 ms (worker) |
| Readout cost | 2,196 to 4,683 ms | unchanged here; PR 5201 fixes it |

Side by side pictures (data only, flat shaded, not the GPU eyepiece): project files `arch-telescope/compare-40km-before-after.png`, `compare-5km-before-after.png`. The 5 km "before" could not be reached in the game: the old zoom stopped at 33 km.

Design 54 has an "As built" section. Not seen on a real GPU.
