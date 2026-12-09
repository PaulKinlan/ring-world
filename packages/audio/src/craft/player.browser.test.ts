// Real Chromium AudioWorklet + OfflineAudioContext tests for `createCraftAudioController` (#1099).
import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { type CraftAudioParams, createCraftAudioController } from '../index.ts';

const RATE = 48_000;

async function renderOfflineCraft(
  params: Readonly<Partial<CraftAudioParams>>,
  seconds = 0.6,
): Promise<{ leftRms: number; rightRms: number; maxDiff: number; peak: number }> {
  const ctx = new OfflineAudioContext(2, Math.floor(seconds * RATE), RATE);
  const ctrl = createCraftAudioController(ctx, { volume: 1 });
  ctrl.update(params);
  await ctrl.ready;
  const buf = await ctx.startRendering();
  ctrl.dispose();

  const l = buf.getChannelData(0);
  const r = buf.getChannelData(1);
  let sl = 0;
  let sr = 0;
  let maxDiff = 0;
  let peak = 0;
  for (let i = 0; i < l.length; i++) {
    const lv = l[i] ?? 0;
    const rv = r[i] ?? 0;
    expect(Number.isFinite(lv) && Number.isFinite(rv)).toBe(true);
    sl += lv * lv;
    sr += rv * rv;
    maxDiff = Math.max(maxDiff, Math.abs(lv - rv));
    peak = Math.max(peak, Math.abs(lv), Math.abs(rv));
  }
  return {
    leftRms: Math.sqrt(sl / l.length),
    rightRms: Math.sqrt(sr / r.length),
    maxDiff,
    peak,
  };
}

async function liveContext(): Promise<AudioContext> {
  const button = document.createElement('button');
  button.textContent = 'start craft audio';
  document.body.append(button);
  const ctx = new AudioContext({ sampleRate: RATE });
  button.onclick = () => void ctx.resume();
  await userEvent.click(button);
  button.remove();
  await ctx.resume();
  return ctx;
}

describe('createCraftAudioController AudioWorklet (#1099)', () => {
  it('renders Flycycle boost, Personal Ship vacuum attenuation, mono collapse, and idle silence in OfflineAudioContext', async () => {
    const fly = await renderOfflineCraft({
      tier: 'flycycle',
      mounted: true,
      speedMps: 75,
      altAglM: 1.5,
      energy: 0.8,
      boostActive: true,
      overWater: true,
      airDensity: 1,
      rollRad: 0.18,
      mono: false,
      gain: 1,
    });
    expect(fly.leftRms).toBeGreaterThan(0.02);
    expect(fly.rightRms).toBeGreaterThan(0.02);
    expect(fly.peak).toBeLessThanOrEqual(1);

    const mono = await renderOfflineCraft({
      tier: 'flycycle',
      mounted: true,
      speedMps: 60,
      airDensity: 1,
      rollRad: 0.2,
      mono: true,
      gain: 1,
    });
    expect(mono.leftRms).toBeGreaterThan(0.02);
    expect(mono.maxDiff).toBe(0);

    const shipAir = await renderOfflineCraft({
      tier: 'ship',
      mounted: true,
      speedMps: 700,
      altAglM: 2000,
      airDensity: 1,
      gain: 1,
    });
    const shipVac = await renderOfflineCraft({
      tier: 'ship',
      mounted: true,
      speedMps: 700,
      altAglM: 35_000,
      airDensity: 0,
      gain: 1,
    });
    expect(shipVac.leftRms).toBeGreaterThan(0.005);
    expect(shipVac.leftRms).toBeLessThan(shipAir.leftRms);

    const idle = await renderOfflineCraft({ tier: 'none', mounted: false, gain: 1 });
    expect(idle.leftRms).toBe(0);
    expect(idle.rightRms).toBe(0);
  });

  it('starts lazily on live AudioContext and disposes cleanly without closing caller ctx', async () => {
    const ctx = await liveContext();
    const ctrl = createCraftAudioController(ctx, { volume: 0.6 });
    ctrl.unlock();
    const f = ctrl.update({
      tier: 'ship',
      mounted: true,
      speedMps: 300,
      airDensity: 0.5,
      boostActive: true,
      gain: 1,
    });
    await ctrl.ready;
    expect(f.boostLevel).toBe(1);
    expect(f.outputLevel).toBeGreaterThan(0);

    ctrl.dispose();
    ctrl.dispose();
    expect(ctrl.disposed).toBe(true);
    expect(ctx.state).not.toBe('closed');
    await ctx.close();
  });
});
