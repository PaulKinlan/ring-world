import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { type StartChimeOptions, startChimeAudio } from '../index.ts';

const RATE = 48_000;

async function renderChimeTail(
  opts: StartChimeOptions,
  seconds = 1.0,
): Promise<{ left: number; right: number }> {
  const ctx = new OfflineAudioContext(2, Math.floor(seconds * RATE), RATE);
  const handle = startChimeAudio(ctx, { volume: 1, ...opts });
  await handle.ready;
  const buf = await ctx.startRendering();
  const l = buf.getChannelData(0);
  const r = buf.getChannelData(1);
  let sl = 0;
  let sr = 0;
  for (let i = 0; i < l.length; i++) {
    const lv = l[i] ?? 0;
    const rv = r[i] ?? 0;
    expect(Number.isFinite(lv) && Number.isFinite(rv)).toBe(true);
    sl += lv * lv;
    sr += rv * rv;
  }
  return { left: Math.sqrt(sl / l.length), right: Math.sqrt(sr / r.length) };
}

async function liveContext(): Promise<AudioContext> {
  const button = document.createElement('button');
  button.textContent = 'start chimes';
  document.body.append(button);
  const ctx = new AudioContext({ sampleRate: RATE });
  button.onclick = () => void ctx.resume();
  await userEvent.click(button);
  button.remove();
  await ctx.resume();
  return ctx;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('startChimeAudio AudioWorklet (#194)', () => {
  it('renders panned procedural chimes and exact silence in OfflineAudioContext', async () => {
    const right = await renderChimeTail({
      initialParams: {
        scaleId: 2,
        materialId: 1,
        gain: 1,
        pan: 1,
        windStrength: 0.9,
        gustStrength: 0.7,
        seed: 42,
        mono: false,
      },
    });
    const silent = await renderChimeTail({
      forceCopyParams: true,
      initialParams: { gain: 0, windStrength: 0.9 },
    });

    expect(right.right).toBeGreaterThan(right.left * 10);
    expect(silent.left).toBe(0);
    expect(silent.right).toBe(0);
  });

  it('streams live SharedArrayBuffer and postMessage updates with clean stats and stop', async () => {
    for (const forceCopyParams of [false, true]) {
      const ctx = await liveContext();
      const handle = startChimeAudio(ctx, {
        forceCopyParams,
        initialParams: { gain: 0, windStrength: 0 },
      });
      await handle.ready;
      handle.setParams({
        scaleId: 1,
        materialId: 0,
        gain: 0.9,
        pan: -0.75,
        windStrength: 0.85,
        gustStrength: 0.6,
        seed: 1234,
      });
      await sleep(300);
      const s = await handle.stats();
      handle.stop();
      await ctx.close();

      expect(s.blocks).toBeGreaterThan(0);
      expect(s.sharedParams).toBe(!forceCopyParams);
      expect(s.failedParamReads).toBe(0);
      expect(s.chimeLevel).toBeGreaterThan(0.01);
      await expect(handle.stats()).rejects.toThrow('not running');
    }
  });
});
