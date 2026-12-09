import { emptyViewState, VIEW_SNAPSHOT_BYTES, type ViewState, writeView } from '@arcward/core';
import { createSnapshotBuffer, SnapshotWriter } from '@arcward/transport';
import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { type StartSoundscapeOptions, startSoundscapeAudio } from '../index.ts';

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
  opts: StartSoundscapeOptions,
  seconds = 1.4,
): Promise<{ left: number; right: number }> {
  const ctx = new OfflineAudioContext(2, Math.floor(seconds * RATE), RATE);
  const handle = startSoundscapeAudio(ctx, view, { volume: 1, ...opts });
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
  button.textContent = 'start soundscape';
  document.body.append(button);
  const ctx = new AudioContext({ sampleRate: RATE });
  button.onclick = () => void ctx.resume();
  await userEvent.click(button);
  button.remove();
  await ctx.resume();
  return ctx;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('startSoundscapeAudio', () => {
  it('renders panned rim shear, cave reverb, and vacuum silence in AudioWorklet (shared & copy paths)', async () => {
    const wallRight = await renderTailRms(viewBuffer({ h: 50, prevH: 50, s: 2, prevS: 2 }), {
      seed: 0x4152_4357_4152_4402n,
      initialParams: { windGain: 0, waterGain: 0, rimProximity: 1, rimPan: 1 },
    });
    const vacuum = await renderTailRms(null, {
      forceCopyParams: true,
      initialParams: { airDensity: 0, rimProximity: 1, highAltitude: 1, enclosure: 1 },
    });
    const cave = await renderTailRms(null, {
      forceCopyParams: true,
      initialParams: { enclosure: 0.9, caveDepth: 0.85, dripActivity: 0.9 },
    });
    const waterfallRight = await renderTailRms(null, {
      forceCopyParams: true,
      initialHeightM: 120,
      initialSpeedMps: 0,
      initialParams: { windGain: 0, waterGain: 1, waterfallProximity: 1, waterfallPan: 1 },
    });

    expect(wallRight.right).toBeGreaterThan(wallRight.left * 3);
    expect(waterfallRight.right).toBeGreaterThan(waterfallRight.left * 3);
    expect(vacuum.left).toBe(0);
    expect(vacuum.right).toBe(0);
    expect(cave.left).toBeGreaterThan(0.01);
  });

  it('streams live SharedArrayBuffer and postMessage parameter updates with clean stats and stop', async () => {
    for (const forceCopyParams of [false, true]) {
      const ctx = await liveContext();
      const handle = startSoundscapeAudio(ctx, null, {
        forceCopyParams,
        initialParams: { windGain: 0, waterGain: 0, rimProximity: 0, enclosure: 0 },
      });
      await handle.ready;
      handle.setMotion(400, 260);
      handle.setParams({
        windGain: 1,
        waterGain: 1,
        rimProximity: 0.9,
        rimPan: -0.8,
        enclosure: 0.8,
        caveDepth: 0.7,
        waterfallProximity: 0.85,
        foliageRustle: 0.8,
        daylight: 0.1,
      });
      await sleep(350);
      const s = await handle.stats();
      handle.stop();
      await ctx.close();

      expect(s.blocks).toBeGreaterThan(0);
      expect(s.sharedParams).toBe(!forceCopyParams);
      expect(s.failedParamReads).toBe(0);
      expect(s.rimLevel).toBeGreaterThan(0.05);
      expect(s.caveLevel).toBeGreaterThan(0.2);
      expect(s.waterfallLevel).toBeGreaterThan(0.05);
      expect(s.craftLevel).toBeGreaterThan(0.01);
      await expect(handle.stats()).rejects.toThrow('not running');
    }
  });
});
