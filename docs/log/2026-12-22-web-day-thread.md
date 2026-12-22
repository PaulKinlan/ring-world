# Come back to what you left (#7424)

[claude] Built the day thread: design 81, decision `2026-12-22-come-back-to-what-you-left`.

What was in the way of coming back, found by reading the code and playing the game:

- The front page picked a new random ring on every visit, so a fire or grove was never seen again.
- Signal fires could only be reached by reloading with a flag, and the render worker only mounts a pass named in the page's flags. The worker now also mounts it when the page hands over the fires port, which the page does when there is first a fire to draw.

Checked in the running game (Chromium, software GPU): a first visit, the offer after six minutes, lighting and feeding a fire, and coming back 20 hours later at dusk with the fire burning. This is the first time a signal fire has been seen in the game itself. On software rendering the fire appears 20 to 60 seconds after the page loads, because passes mount between very slow frames; a real GPU has not been tried.

A test that speeds up the clock must not leave a fire lit in the future: the fire log refuses it on load, and the fire looks broken.

The first download had about 155 bytes left before its limit, so the code that takes a player home is not in it. `main.ts` checks for a saved record on the front page and only then fetches `day-thread/home.ts`, a file of about 1 KB, before the game starts. A new player downloads nothing extra.

After main grew, about 60 bytes were left, so the build no longer includes Vite's `modulepreload` polyfill (448 bytes gzipped). Every browser with WebGPU has it built in.
