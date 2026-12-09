import { describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { createFaunaAudioController } from './player.ts';

const RATE = 48_000;

async function liveContext(): Promise<AudioContext> {
  const button = document.createElement('button');
  button.textContent = 'start fauna audio';
  document.body.append(button);
  const ctx = new AudioContext({ sampleRate: RATE });
  button.onclick = () => void ctx.resume();
  await userEvent.click(button);
  button.remove();
  await ctx.resume();
  return ctx;
}

describe('createFaunaAudioController AudioWorklet (#1309)', () => {
  it('renders finite stereo wildlife calls and exact vacuum silence in OfflineAudioContext', async () => {
    const ctx = new OfflineAudioContext(2, Math.floor(0.6 * RATE), RATE);
    const ctrl = createFaunaAudioController(ctx, { volume: 0.9, seed: 42 });
    ctrl.update({
      faunaDensity: 0.9,
      ecologyHealth: 0.95,
      birdActivity: 0.95,
      insectActivity: 0.85,
      gliderActivity: 0.9,
      gliderPan: 0.8,
      herdProximity: 0.65,
      herdPan: -0.5,
      daylight: 0.42,
      dawnDuskFactor: 0.92,
      airDensity: 1,
    });
    await ctrl.ready;
    ctrl.triggerCall('glider', 0.85, 0.95);
    ctrl.triggerCall('bird', -0.4, 0.9);
    const pre = await ctrl.stats();
    expect(pre).not.toBeNull();

    const buf = await ctx.startRendering();
    const l = buf.getChannelData(0);
    const r = buf.getChannelData(1);
    let sumL = 0;
    let sumR = 0;
    for (let i = 0; i < l.length; i++) {
      const lv = l[i] ?? 0;
      const rv = r[i] ?? 0;
      expect(Number.isFinite(lv) && Number.isFinite(rv)).toBe(true);
      sumL += lv * lv;
      sumR += rv * rv;
    }
    expect(Math.sqrt((sumL + sumR) / (2 * l.length))).toBeGreaterThan(0.005);
    ctrl.dispose();

    // Vacuum silence produces exact 0 samples cleanly without launching extra nodes
    const vacCtx = new OfflineAudioContext(2, Math.floor(0.2 * RATE), RATE);
    const createGainSpy = vi.spyOn(vacCtx, 'createGain');
    const vacCtrl = createFaunaAudioController(vacCtx, { volume: 1, seed: 42 });
    vacCtrl.update({ birdActivity: 0.9, airDensity: 0 });
    await vacCtrl.ready;
    expect(createGainSpy).not.toHaveBeenCalled();
    const vacBuf = await vacCtx.startRendering();
    let maxAbs = 0;
    for (const v of vacBuf.getChannelData(0)) maxAbs = Math.max(maxAbs, Math.abs(v));
    expect(maxAbs).toBe(0);
    vacCtrl.dispose();
  });

  it('starts live worklet after user gesture and preserves caller AudioContext on dispose()', async () => {
    const ctx = await liveContext();
    const ctrl = createFaunaAudioController(ctx, { volume: 0.4, seed: 7 });
    ctrl.unlock();
    ctrl.update({ birdActivity: 0.85, ecologyHealth: 0.8, airDensity: 1 });
    await ctrl.ready;
    ctrl.triggerCall('bird', 0.25, 0.8);
    await new Promise((r) => setTimeout(r, 150));
    const s = await ctrl.stats();
    ctrl.dispose();
    expect(s?.blocks ?? 0).toBeGreaterThan(0);
    expect(ctx.state).not.toBe('closed');
    await ctx.close();
  });
});
