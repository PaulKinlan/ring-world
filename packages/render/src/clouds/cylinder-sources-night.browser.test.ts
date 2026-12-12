// WebGPU test for `?flags=cylinder-light-sources` in CloudsPass (task cylinder-light-sources-shader): at a closed cylinder's night (lamp off, mirrors shut) the clouds are dark. The M1 cloud ambient (`skyLight` in `buildCloudMarchWgsl`) reads day from the light's elevation, so a source that stays overhead when dark lit them at night; the frame light now points below the horizon when the sources are dark (`CYLINDER_NIGHT_DIRECTION_SHARE`).
import { floorMod, type RenderPass, type RingSpec } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { HifiSkyPass } from '../atmosphere-hifi/hifi-sky-pass.ts';
import { createAtmosphereHifiPass } from '../atmosphere-hifi/pass.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { cylinderSourcesLightFill } from '../sky/light-compat.ts';
import { buildOneillCylinderRingSpec } from '../sky/oneill.ts';
import { createSkyPass, flag as skyFlag } from '../sky/pass.ts';
import { skyPresetById, withLightKind } from '../sky/presets.ts';
import { CloudsPass, flag as cloudsFlag } from './pass.ts';

const W = 96;
const H = 54;
const made: Renderer[] = [];

afterEach(() => {
  for (const r of made.splice(0)) r.destroy();
});

async function waitFor(cond: () => boolean, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((res) => setTimeout(res, 2));
  }
}

function meanLuma(rgba: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    sum += 0.2126 * (rgba[i] ?? 0) + 0.7152 * (rgba[i + 1] ?? 0) + 0.0722 * (rgba[i + 2] ?? 0);
  }
  return sum / (rgba.length / 4);
}

/** Game time at which the ring's first source is at day fraction `f`. */
function timeAtSourceFraction(ring: RingSpec, f: number): number {
  const src = ring.lightSources?.[0];
  if (!src) throw new Error('ring has no light sources');
  return floorMod(f - src.phase, 1) * src.dayLengthS;
}

type Kind = 'sky' | 'hifi';

/** Mean luma of one frame of the sky tier `kind`, with or without a dense cloud layer, the flag on. */
async function frameLuma(
  kind: Kind,
  withClouds: boolean,
  ring: RingSpec,
  timeS: number,
): Promise<number> {
  const passes: RenderPass[] = [];
  if (kind === 'sky') passes.push(createSkyPass());
  else {
    const prepare = createAtmosphereHifiPass();
    passes.push(prepare, new HifiSkyPass(prepare));
  }
  const flags = new Set<string>([
    kind === 'sky' ? skyFlag : 'atmo-hifi',
    CYLINDER_LIGHT_SOURCES_FLAG,
  ]);
  if (withClouds) {
    const clouds = new CloudsPass({ layer: { coverage: 0.9 } });
    clouds.reprojectEnabled = false;
    passes.push(clouds);
    flags.add(cloudsFlag);
  }
  const view = new FakeView();
  const r = new Renderer({
    size: { width: W, height: H },
    flags,
    quality: 'high',
    view,
    input: null,
    passes: passes.map((p) => ({ id: p.name, module: { default: () => p } })),
  });
  made.push(r);
  // The render worker's choice under the flag (worker.ts).
  r.uniforms.lightFill = cylinderSourcesLightFill;
  await r.start();
  r.setRing(ring);
  await waitFor(() => r.stats.passes.length === passes.length);
  // On the floor, looking along the axis and up at the cloud deck between floor and axis.
  view.set({ ts0: 0, s: 0, u: 0, h: 60, yaw: Math.PI / 2, pitch: 0.7, fovRad: 1.3, timeS }, true);
  await captureFrame(r);
  return meanLuma((await captureFrame(r)).rgba);
}

// Lamp-lit and window-lit cylinders on an axis-line base ring with air.
const axisBase = withLightKind(skyPresetById('orbital').spec, 'artificial', {
  kind: 'axis-line',
  condition: 1,
});
const cylinders = [
  buildOneillCylinderRingSpec(axisBase, 'island-three'),
  buildOneillCylinderRingSpec(axisBase, 'island-three-banded'),
];

describe('CloudsPass under ?flags=cylinder-light-sources (WebGPU)', () => {
  for (const kind of ['sky', 'hifi'] as const) {
    it(`leaves the clouds dark at the sources night and lit at their noon (${kind} tier)`, async (t) => {
      if (!(await navigator.gpu?.requestAdapter())) return t.skip();
      for (const ring of cylinders) {
        const night = timeAtSourceFraction(ring, 0.9);
        const noon = timeAtSourceFraction(ring, 0.5);
        const nightBare = await frameLuma(kind, false, ring, night);
        const nightClouds = await frameLuma(kind, true, ring, night);
        const noonBare = await frameLuma(kind, false, ring, noon);
        const noonClouds = await frameLuma(kind, true, ring, noon);
        console.log(
          `${kind} ${ring.lightSources?.[0]?.kind}: night ${nightBare.toFixed(2)} -> ${nightClouds.toFixed(2)} with clouds, noon ${noonBare.toFixed(2)} -> ${noonClouds.toFixed(2)}`,
        );
        // The deck is drawn: it changes the noon frame (a white deck over a bright sky, so by a few levels only; headless Chromium on an NVIDIA GB10 over Vulkan, lamp cylinder: 220.9 bare, 228.2 with clouds).
        expect(noonClouds - noonBare).toBeGreaterThan(3);
        // At night the clouds add almost nothing. Same adapter, lamp cylinder, sky tier: 4.7 bare and 6.4 with clouds; with the light left overhead at night (the change removed) 4.7 and 41.9. The hifi tier takes its ambient from the sky-light integral and stays near dark either way (3.2 and 5.5; 6.5 and 8.9 without the change), so only the sky tier tells the change apart.
        expect(nightClouds - nightBare).toBeLessThan(5);
      }
    }, 300_000);
  }
});
