import { describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { createSystemSpaceAudioController } from './player.ts';

const RATE = 48_000;

async function liveContext(): Promise<AudioContext> {
  const button = document.createElement('button');
  button.textContent = 'start system-space audio';
  document.body.append(button);
  const ctx = new AudioContext({ sampleRate: RATE });
  button.onclick = () => void ctx.resume();
  await userEvent.click(button);
  button.remove();
  await ctx.resume();
  return ctx;
}

describe('createSystemSpaceAudioController AudioWorklet (#1441)', () => {
  it('renders finite stereo cabin/launch/gate audio and exact vacuum silence in OfflineAudioContext', async () => {
    const ctx = new OfflineAudioContext(2, Math.floor(0.5 * RATE), RATE);
    const ctrl = createSystemSpaceAudioController(ctx, { volume: 0.9, seed: 42 });
    ctrl.updateSnapshot({
      active: true,
      phase: 'launching',
      phaseProgress: 0.65,
      airDensity: 0.05,
      cabinPressurized: true,
      cabinLevel: 0.85,
      dockPan: 0.55,
    });
    await ctrl.ready;
    ctrl.triggerEvent('rim-launch', 0.2, 0.9);
    ctrl.triggerEvent('gate-jump', 0.6, 0.95);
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
    expect(Math.sqrt((sumL + sumR) / (2 * l.length))).toBeGreaterThan(0.01);
    ctrl.dispose();

    // Unpressurized orbital vacuum renders exact 0 samples cleanly without allocating Web Audio nodes
    const vacCtx = new OfflineAudioContext(2, Math.floor(0.2 * RATE), RATE);
    const createGainSpy = vi.spyOn(vacCtx, 'createGain');
    const vacCtrl = createSystemSpaceAudioController(vacCtx, { volume: 1, seed: 42 });
    vacCtrl.update({
      active: true,
      phase: 'orbital',
      cabinPressurized: false,
      airDensity: 0,
      returnPlasma: 0.9,
    });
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
    const ctrl = createSystemSpaceAudioController(ctx, { volume: 0.45, seed: 7 });
    ctrl.unlock();
    ctrl.update({
      active: true,
      phase: 'returning',
      cabinPressurized: true,
      cabinLevel: 0.75,
      airDensity: 0.7,
      returnPlasma: 0.8,
      dockPan: -0.35,
    });
    await ctrl.ready;
    ctrl.triggerEvent('gate-jump', 0.25, 0.85);
    await new Promise((r) => setTimeout(r, 140));
    const s = await ctrl.stats();
    ctrl.dispose();
    expect(s?.blocks ?? 0).toBeGreaterThan(0);
    expect(ctx.state).not.toBe('closed');
    await ctx.close();
  });
});
