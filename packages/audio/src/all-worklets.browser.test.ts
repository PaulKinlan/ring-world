// Real Chromium AudioWorklet registration & rendering coverage across all 24 modules
// converted from raw `new URL('./worklet.ts', import.meta.url)` to Vite `?worker&url` (#4780).
import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import {
  createAmbientMusicController,
  startAlpineGlacier,
  startAuroraChoir,
  startBeaconChimes,
  startBiomeAmbience,
  startBuildersGate,
  startCaveDrip,
  startCoralLagoon,
  startCylinderResonance,
  startDesertCanyon,
  startExcavationBed,
  startHabitatAcoustics,
  startObsidianSteppe,
  startRedwoodCanopy,
  startSalarSaltflats,
  startShelterHearth,
  startSoaringWind,
  startStormFrontAudio,
  startTidalEstuary,
  startTransitMaglev,
  startTraversalAudio,
  startUnifiedAudioWorklet,
  startVolcanicGeothermal,
  startWaterAcoustics,
} from './index.ts';

const RATE = 48_000;
const OFFLINE_WORKLETS: ReadonlyArray<
  readonly [
    name: string,
    start: (ctx: BaseAudioContext) => { readonly ready: Promise<void>; stop(): void },
  ]
> = [
  ['alpine-glacier', (ctx) => startAlpineGlacier(ctx)],
  ['aurora-choir', (ctx) => startAuroraChoir(ctx)],
  ['beacon-chimes', (ctx) => startBeaconChimes(ctx)],
  ['biome-ambience', (ctx) => startBiomeAmbience(ctx)],
  ['builders-gate', (ctx) => startBuildersGate(ctx)],
  ['cave-drip', (ctx) => startCaveDrip(ctx)],
  ['coral-lagoon', (ctx) => startCoralLagoon(ctx)],
  ['cylinder-resonance', (ctx) => startCylinderResonance(ctx)],
  ['desert-canyon', (ctx) => startDesertCanyon(ctx)],
  ['excavation-bed', (ctx) => startExcavationBed(ctx)],
  ['habitat-acoustics', (ctx) => startHabitatAcoustics(ctx)],
  ['maglev-transit', (ctx) => startTransitMaglev(ctx)],
  ['obsidian-steppe', (ctx) => startObsidianSteppe(ctx)],
  ['redwood-canopy', (ctx) => startRedwoodCanopy(ctx)],
  ['salar-saltflats', (ctx) => startSalarSaltflats(ctx)],
  ['shelter-hearth', (ctx) => startShelterHearth(ctx)],
  ['soaring-wind', (ctx) => startSoaringWind(ctx)],
  ['storm-audio', (ctx) => startStormFrontAudio(ctx)],
  ['tidal-estuary', (ctx) => startTidalEstuary(ctx)],
  ['traversal-audio', (ctx) => startTraversalAudio(ctx)],
  ['unified-worklet', (ctx) => startUnifiedAudioWorklet(ctx)],
  ['volcanic-geothermal', (ctx) => startVolcanicGeothermal(ctx)],
  ['water-acoustics', (ctx) => startWaterAcoustics(ctx)],
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function liveContext(): Promise<AudioContext> {
  const button = document.createElement('button');
  button.textContent = 'start music worklet';
  document.body.append(button);
  const ctx = new AudioContext({ sampleRate: RATE });
  button.onclick = () => void ctx.resume();
  await userEvent.click(button);
  button.remove();
  await ctx.resume();
  return ctx;
}

describe('all 24 ?worker&url AudioWorklets (#4780)', () => {
  it('registers all 23 start* worklet processors in OfflineAudioContext and renders finite audio', async () => {
    expect(OFFLINE_WORKLETS).toHaveLength(23);
    for (const [name, startFn] of OFFLINE_WORKLETS) {
      const ctx = new OfflineAudioContext(2, 2048, RATE);
      const handle = startFn(ctx);
      await handle.ready;
      const rendered = await ctx.startRendering();
      expect(rendered.numberOfChannels, name).toBe(2);
      expect(rendered.length, name).toBe(2048);
      for (let ch = 0; ch < 2; ch++) {
        const samples = rendered.getChannelData(ch);
        for (let i = 0; i < samples.length; i++) {
          expect(Number.isFinite(samples[i] ?? 0), `${name} ch${ch}[${i}]`).toBe(true);
        }
      }
      handle.stop();
    }
  });

  it('boots arcward-music AudioWorklet on a live AudioContext instead of falling back', async () => {
    const ctx = await liveContext();
    const music = createAmbientMusicController(ctx, { bloomCooldownMs: 0 });
    try {
      music.unlock();
      expect(music.triggerBloom('dawn')).toBe(true);
      let stats = await music.stats();
      for (let i = 0; i < 40 && stats.blocks === 0; i++) {
        await sleep(25);
        stats = await music.stats();
      }
      expect(stats.blocks).toBeGreaterThan(0);
      expect(stats.active).toBe(true);
    } finally {
      music.stop();
      await ctx.close();
    }
  });
});
