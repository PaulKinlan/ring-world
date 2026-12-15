import { emptyViewState, VIEW_SNAPSHOT_BYTES, type ViewState, writeView } from '@arcward/core';
import { createSnapshotBuffer, SnapshotWriter } from '@arcward/transport';
import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { type StartAmbienceOptions, startAmbienceAudio } from '../index.ts';

const RATE = 48_000;

function viewBuffer(state: Partial<ViewState>): SharedArrayBuffer {
  const { shared, buffer } = createSnapshotBuffer(VIEW_SNAPSHOT_BYTES);
  expect(shared).toBe(true);
  const w = new SnapshotWriter(buffer, { name: 'view' });
  w.write(writeView, { ...emptyViewState(), ...state });
  return buffer as SharedArrayBuffer;
}

async function renderTailRms(
  view: SharedArrayBuffer | null,
  opts: StartAmbienceOptions,
  seconds = 1.5,
): Promise<{ left: number; right: number }> {
  const ctx = new OfflineAudioContext(2, Math.floor(seconds * RATE), RATE);
  const handle = startAmbienceAudio(ctx, view, { volume: 1, ...opts });
  await handle.ready;
  const buf = await ctx.startRendering();
  const l = buf.getChannelData(0);
  const r = buf.getChannelData(1);
  const start = Math.floor(l.length * 0.5);
  const count = l.length - start;
  let sl = 0;
  let sr = 0;
  for (let i = start; i < l.length; i++) {
    const lv = l[i] ?? 0;
    const rv = r[i] ?? 0;
    expect(Number.isFinite(lv) && Number.isFinite(rv)).toBe(true);
    sl += lv * lv;
    sr += rv * rv;
  }
  return { left: Math.sqrt(sl / count), right: Math.sqrt(sr / count) };
}

async function liveContext(): Promise<AudioContext> {
  const button = document.createElement('button');
  button.textContent = 'start ambience';
  document.body.append(button);
  const ctx = new AudioContext({ sampleRate: RATE });
  button.onclick = () => void ctx.resume();
  await userEvent.click(button);
  button.remove();
  await ctx.resume();
  return ctx;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function pollStats(
  handle: ReturnType<typeof startAmbienceAudio>,
  ready: (stats: Awaited<ReturnType<typeof handle.stats>>) => boolean,
  maxWaitMs = 2000,
): Promise<Awaited<ReturnType<typeof handle.stats>>> {
  const deadline = performance.now() + maxWaitMs;
  let stats = await handle.stats();
  while (!ready(stats) && performance.now() < deadline) {
    await sleep(50);
    stats = await handle.stats();
  }
  return stats;
}

describe('startAmbienceAudio', () => {
  it('renders finite wind, attenuates under shelter, and goes silent in vacuum (shared & copy paths)', async () => {
    const exposed = await renderTailRms(viewBuffer({ h: 500, prevH: 500, s: 10.4, prevS: 10 }), {
      seed: 0x4152435741524401n,
    });
    const sheltered = await renderTailRms(viewBuffer({ h: 500, prevH: 500, s: 10.4, prevS: 10 }), {
      seed: 0x4152435741524401n,
      initialParams: { shelter: 1 },
    });
    const vacuum = await renderTailRms(null, {
      forceCopyParams: true,
      initialParams: { airDensity: 0, waterProximity: 1 },
    });
    const copyWater = await renderTailRms(null, {
      forceCopyParams: true,
      initialParams: { windGain: 0, waterProximity: 1, waterFlow: 0.9, waterPan: 1 },
    });

    expect(exposed.left).toBeGreaterThan(0.01);
    expect(sheltered.left).toBeLessThan(exposed.left * 0.35);
    expect(vacuum.left).toBe(0);
    expect(vacuum.right).toBe(0);
    expect(copyWater.right).toBeGreaterThan(copyWater.left * 15);
  });

  it('streams live parameter updates lock-free and via postMessage fallback with clean stats and stop', async () => {
    for (const forceCopyParams of [false, true]) {
      const ctx = await liveContext();
      const handle = startAmbienceAudio(ctx, null, {
        forceCopyParams,
        initialParams: { windGain: 0, waterProximity: 0 },
      });
      await handle.ready;
      handle.setParams({ waterProximity: 1, waterFlow: 0.8 });
      const s = await pollStats(handle, (stats) => stats.blocks > 0 && stats.waterLevel > 0.15);
      handle.stop();
      await ctx.close();
      expect(s.blocks).toBeGreaterThan(0);
      expect(s.sharedParams).toBe(!forceCopyParams);
      expect(s.failedParamReads).toBe(0);
      expect(s.waterLevel).toBeGreaterThan(0.15);
      await expect(handle.stats()).rejects.toThrow('not running');
    }
  });

  it('rejects stats requests left open when stop is called before ready', async () => {
    const handle = startAmbienceAudio(new OfflineAudioContext(2, RATE, RATE), null);
    const pending = handle.stats();
    handle.stop();
    await expect(pending).rejects.toThrow('audio stopped');
  });

  it('sanitizes non-finite or negative initial volume without throwing (#616)', () => {
    const ctx = new OfflineAudioContext(2, RATE, RATE);
    const a = startAmbienceAudio(ctx, null, { volume: Number.NaN });
    expect(a.output.gain.value).toBe(0);
    a.stop();
    const b = startAmbienceAudio(ctx, null, { volume: -2 });
    expect(b.output.gain.value).toBe(0);
    b.stop();
    const c = startAmbienceAudio(ctx, null, { volume: 10 });
    expect(c.output.gain.value).toBe(2);
    c.stop();
  });

  it('sanitizes fixedStrength and setWindOverride without silencing or poisoning output (#820)', async () => {
    const ctx = await liveContext();
    const handle = startAmbienceAudio(ctx, null, {
      fixedStrength: Number.NaN,
      initialParams: { waterGain: 0 },
    });
    await handle.ready;
    // Negative override clamps to 0 (calm) rather than disabling the override.
    handle.setWindOverride(-0.5);
    await sleep(350);
    const calm = (await handle.stats()).windLevel;
    // >1 override clamps to 1 (gale) rather than exploding gain.
    handle.setWindOverride(5);
    await sleep(250);
    const gale = (
      await pollStats(
        handle,
        (stats) => Number.isFinite(stats.windLevel) && stats.windLevel > calm * 2,
      )
    ).windLevel;
    // NaN resets override cleanly without poisoning DSP state.
    handle.setWindOverride(Number.NaN);
    await sleep(250);
    const recovered = (await handle.stats()).windLevel;
    handle.stop();
    await ctx.close();
    expect(Number.isFinite(calm) && calm >= 0).toBe(true);
    expect(Number.isFinite(gale) && gale > calm * 2).toBe(true);
    expect(Number.isFinite(recovered) && recovered > 0).toBe(true);
  });
});
