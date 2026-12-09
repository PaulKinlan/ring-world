import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { startFootstepAudio } from '../index.ts';

const RATE = 48_000;

async function liveContext(): Promise<AudioContext> {
  const button = document.createElement('button');
  button.textContent = 'start footsteps';
  document.body.append(button);
  const ctx = new AudioContext({ sampleRate: RATE });
  button.onclick = () => void ctx.resume();
  await userEvent.click(button);
  button.remove();
  await ctx.resume();
  return ctx;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('startFootstepAudio AudioWorklet (#1172)', () => {
  it('renders finite material footsteps and vacuum silence in OfflineAudioContext', async () => {
    const ctx = new OfflineAudioContext(2, Math.floor(0.5 * RATE), RATE);
    const handle = startFootstepAudio(ctx, { volume: 1, seed: 77 });
    await handle.ready;
    handle.trigger('metal', 'step', 0.9, 0.7);
    // Round-trip stats() so the FIFO MessagePort delivers the trigger before frame 0 renders.
    const pre = await handle.stats();
    expect(pre.totalTriggered).toBe(1);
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
    expect(Math.sqrt(sumR / r.length)).toBeGreaterThan(0.01);
    expect(Math.sqrt(sumR / r.length)).toBeGreaterThan(Math.sqrt(sumL / l.length) * 1.5);

    // Vacuum ring produces exact 0 silence.
    const vacCtx = new OfflineAudioContext(2, Math.floor(0.25 * RATE), RATE);
    const vacHandle = startFootstepAudio(vacCtx, {
      volume: 1,
      initialParams: { airDensity: 0 },
    });
    await vacHandle.ready;
    vacHandle.trigger('rock', 'land', 1, 0);
    await vacHandle.stats();
    const vacBuf = await vacCtx.startRendering();
    let maxAbs = 0;
    for (const v of vacBuf.getChannelData(0)) maxAbs = Math.max(maxAbs, Math.abs(v));
    expect(maxAbs).toBe(0);
  });

  it('triggers live footsteps with clean stats and stop()', async () => {
    const ctx = await liveContext();
    const handle = startFootstepAudio(ctx, { volume: 0.4 });
    await handle.ready;
    handle.trigger('grass', 'step', 0.7, -0.14);
    handle.trigger('water', 'land', 0.85, 0);
    await sleep(220);
    const s = await handle.stats();
    handle.stop();
    await ctx.close();

    expect(s.blocks).toBeGreaterThan(0);
    expect(s.totalTriggered).toBe(2);
    await expect(handle.stats()).rejects.toThrow('not running');
  });
});
