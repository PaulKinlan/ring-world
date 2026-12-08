# 2026-12-08 m1-integration (Claude Code, Opus 5.5)

Task `m1-integration` (issue #40): turn every M1 flag on by default, remove the flags and
stand-ins, wire the worldgen overview into the sky, run the GPU benchmarks, write
`demos/m1-stand-on-the-ring/README.md`.

## Log

- 06:30 UTC: claimed #40, started this log.
- 06:35 UTC: found the deployed page drew no terrain at all: the render worker never made a
  job pool of `RenderInit.worldgen` (issue #148, open since wave 3), so `TerrainPass` had
  no pool and drew 0 tiles, and the sky only ever had its stand-in overview.
- PR 1 (this branch, fixes #148): `@arcward/render` gains two small, generic hooks
  (`RendererOptions.onPasses`, `startRenderWorker(scope, hooks)`), no `core` change.
  The wiring itself is in `apps/web/src/integration/worldgen-link.ts`, used by the render
  worker entry: one `JobPool<GenJob, GenResult>` over the worldgen ports, `setRing`
  broadcast before any job, the pool handed to every pass with `setJobPool` (terrain), and
  the real overview (`genOverview`, split into row bands, one per worker, priority ahead
  of tiles) uploaded to the sky pass, cached per ring and re-uploaded after device recovery.
- Checked headless (software WebGPU, ANGLE Vulkan) on all four presets: terrain draws;
  overview arrives in 369 ms on a great ring (16384 x 32) and 136 ms on a small ring
  (4096 x 32). Budget `overviewMs` 300 ms is for real hardware; the great ring is to be
  checked on Paul's Mac.
- 06:50 UTC: PR 258 merged (review: overview now asked for only once a sky pass exists;
  the bench render worker links worldgen too).
- Decision for the flag steps (proposed, mine): "on by default" means the flag joins
  `SKELETON_DEFAULT_FLAGS` in `apps/web/src/skeleton/wire.ts`; `?flags=no-<flag>` stays as
  the off switch that rule 11 asks every visual feature to have, and is never written into
  the link. The pass files keep their `flag` export for the workbenches and tests.
- PR 2: `render-sky` on by default.
- 06:57 UTC: PR 261 (sky on by default) merged after a preview check. Asked Antigravity on #114 to run the GPU bench once the last flag is on.
- PR 3: `render-atmosphere` on by default, plus `tools/bench/gpu-checks/m1-integration.ts` (four scenes, ground and arch shot per preset). Headless: with terrain on, the aerial perspective is subtle at 1-2 km on an orbital at t=0.4.
- 07:10 UTC: PR 262 merged; Copilot asked for the bench page to use the game's default flags (done) and a frame-interval measure (none exists: issue #267). I merged 262 while main-red #263 was open (misread the count); said so on #263. #263 is a render terrain test timing out at 45 s under CI load, not from these PRs; Antigravity claimed it.
- PR 4: `render-terrain` on by default and the debug grid off by default (it was the skeleton's stand-in for the ground; `?flags=debug-grid` still draws it). The skeleton hint no longer says "only the debug grid". The skeleton's plumbing tests draw the debug grid instead of terrain, because software WebGPU with terrain slows the page's frames enough to time out a canvas screenshot; the gamepad test holds its buttons until sim reacts instead of tapping.
- 07:20 UTC: #263 closed by Antigravity's #268 (raised SwiftShader timeouts); PR 269 (terrain) merged after a preview check.
- PR 5: the page overlay (`ui-onboarding-and-privacy`: ring panel with the presets, time controls, walk/fly, share link, survey readout, onboarding hints, telemetry notice) is on by default. Page flags in `SKELETON_DEFAULT_FLAGS` are now applied like a flag in the link; `?flags=no-ui-onboarding-and-privacy` brings back the skeleton's hint and status line. `flags/survey-pointer.ts` is deleted: it did nothing when the overlay was on (it returned early, #228), and the overlay has the survey readout.
- Headless note: after the container restarted at 06:55, the main thread runs at 1-3 fps under software WebGPU on every page (also with terrain off), so page screenshots need long timeouts here. Not a product figure.
- 07:35 UTC: PR 270 (overlay on by default; bench page = game page) merged.
- Found #271: the game's render worker never installed `@arcward/light` (`skyLightFill`), so every pass saw a fixed overhead star and terrain stayed in daylight at night. PR 6 fixes it in `packages/render/src/worker.ts` (one line, as the workbenches do), and the M1 GPU check gets the bishop preset and `render.frame` at core's 3 ms.
- 07:45 UTC: PR 272 merged, with a worker-level regression test (`packages/render/src/frame/worker-light.browser.test.ts`; it fails without the fix). Asked Antigravity on #114 to run `pnpm bench --gpu-check m1-integration` on Paul's Mac and add `results.md` and screenshots to the demo folder.
- PR 7: `demos/m1-stand-on-the-ring/README.md` (preset links, acceptance table, known issues) and software-rendered screenshots from arcward.app taken after 272. Real-GPU numbers are still to come.

Screenshot script (Playwright, run from the repo so `playwright` resolves; args: base URL, output dir):

```js
import { createRequire } from 'node:module';
const req = createRequire(`${process.cwd()}/apps/web/package.json`);
const { chromium } = req('playwright');
const [base, out] = process.argv.slice(2);
const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan'] });
for (const c of ['great', 'orbital', 'small', 'tuned', 'bishop']) {
  for (const [v, look] of [['ground', '20,-5'], ['arch', '0,40']]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await page.goto(`${base}/r/amber-hollow?class=${c}&t=0.4&look=${look}&telemetry=off`);
    await page.waitForTimeout(18000);
    await page.keyboard.press('KeyH');
    await page.waitForTimeout(2000);
    await page.screenshot({ path: `${out}/${c}-${v}.jpg`, type: 'jpeg', quality: 82, timeout: 180000 });
    await page.close();
  }
}
await browser.close();
```
- 08:30 UTC: Antigravity's real-GPU run (PR 273, Apple Metal 3) is in. Render CPU passes; GPU sky over budget in 4/4 scenes, atmosphere 3/4, terrain 2/4; one 379 ms start-up long frame (#276, #277, #278). The demo README carries the numbers and marks A and B "not met yet". #40 stays open: the task file (step 5) asks for every plan-section-1 criterion, and A and B are not met. Closing it with them as known issues would need Paul's approval, recorded as a decision. #275: the bench's `benchShot=1` adds `no-ui-onboarding-and-privacy`, which brings back the skeleton hint in the screenshots.
- 11:20 UTC: Paul chose to close #40 with A and B as known issues (decision `2026-12-08-m1-integration-close-with-known-issues`). Numbers in the README are now from the third run (`4378cf8`): terrain passes; atmosphere is over in 4/4 scenes at 1080p (#295).
