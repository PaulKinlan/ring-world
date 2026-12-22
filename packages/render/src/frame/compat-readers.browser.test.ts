import { expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { registerDeviceFeatureLevel } from '../device/device.ts';
import { deviceFeatureLevel, featureLevelRequiredLimits } from '../device/feature-level.ts';
import { ReflectionProbe } from '../reflections/probe.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { DEPTH_COPY_ORDER } from './depth-copy.ts';
import type { PassModule } from './pass-filter.ts';
import { registerSceneDepthCompat } from './scene-depth-compat.ts';

const readers = [
  'ambient',
  'arch-earthshine',
  'caves-lighting',
  'clouds',
  'contact-shadows',
  'ecology',
  'hero-landmarks',
  'inscriptions',
  'micro-life',
  'noctilucent-clouds',
  'signal-cairns',
  'sun-shafts',
  'transit-ride',
  'twilight-arch',
  'underground-caves',
  'valley-mist',
  'waterfalls',
  'weather-terminator',
  'weather',
  'world-markings',
  'reflections',
];

it('builds depth readers and dispatches the probe on a compatibility device', async (t) => {
  const adapter = await navigator.gpu?.requestAdapter({
    featureLevel: 'compatibility',
  } as GPURequestAdapterOptions);
  if (!adapter) return t.skip();
  const d = await adapter.requestDevice({
    requiredLimits: featureLevelRequiredLimits(
      'compatibility',
      adapter.limits as unknown as Record<string, number>,
    ),
  });
  t.onTestFinished(() => d.destroy());
  if (deviceFeatureLevel('compatibility', d.features, d.limits) !== 'compatibility')
    return t.skip();
  registerDeviceFeatureLevel(d, 'compatibility');
  registerSceneDepthCompat();
  const modules = import.meta.glob<PassModule>('../*/pass.ts');
  const ring = debugRing();
  for (const id of readers) {
    const load = modules[`../${id}/pass.ts`];
    if (!load) throw new Error(id);
    const pass = (await load()).default();
    expect(pass.order, id).toBeGreaterThan(DEPTH_COPY_ORDER);
    d.pushErrorScope('validation');
    try {
      await pass.init(d, ring);
      if ('warmupGpu' in pass && typeof pass.warmupGpu === 'function') await pass.warmupGpu();
    } finally {
      pass.destroy();
      expect((await d.popErrorScope())?.message, id).toBeUndefined();
    }
  }
  d.pushErrorScope('validation');
  const shadows = ShadowResources.acquire(d);
  expect(shadows.bindGroup).toBeDefined();
  shadows.release();
  const probe = new ReflectionProbe(d);
  probe.prepare(
    { ring, sunDir: [0, 0, 1], sunColor: [1, 1, 1], skyLight: 1, warmth: 0, archBrightness: 1 },
    0,
    10,
  );
  const encoder = d.createCommandEncoder();
  const compute = encoder.beginComputePass();
  probe.encodeIntoPass(compute);
  compute.end();
  probe.finishBake(encoder);
  d.queue.submit([encoder.finish()]);
  probe.destroy();
  expect((await d.popErrorScope())?.message).toBeUndefined();
});
