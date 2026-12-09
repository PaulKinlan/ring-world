import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { startWeatherAudio, type ThunderArrivalEvent } from '../index.ts';

const RATE = 48_000;

async function liveContext(): Promise<AudioContext> {
  const button = document.createElement('button');
  button.textContent = 'start weather';
  document.body.append(button);
  const ctx = new AudioContext({ sampleRate: RATE });
  button.onclick = () => void ctx.resume();
  await userEvent.click(button);
  button.remove();
  await ctx.resume();
  return ctx;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('startWeatherAudio AudioWorklet (#1189)', () => {
  it('renders rain and delayed panned thunder with vacuum silence in OfflineAudioContext', async () => {
    const ctx = new OfflineAudioContext(2, Math.floor(0.9 * RATE), RATE);
    const handle = startWeatherAudio(ctx, {
      volume: 1,
      seed: 42,
      initialParams: { rainIntensity: 0.65 },
    });
    await handle.ready;
    handle.scheduleThunder(68.6, 0.9, 0.95); // ~0.2 s delay
    await handle.stats();
    const buf = await ctx.startRendering();
    const l = buf.getChannelData(0);
    const r = buf.getChannelData(1);

    let sumL = 0;
    let sumR = 0;
    const post = Math.floor(RATE * 0.25);
    for (let i = post; i < l.length; i++) {
      const lv = l[i] ?? 0;
      const rv = r[i] ?? 0;
      expect(Number.isFinite(lv) && Number.isFinite(rv)).toBe(true);
      sumL += lv * lv;
      sumR += rv * rv;
    }
    const count = l.length - post;
    expect(Math.sqrt(sumR / count)).toBeGreaterThan(0.05);
    expect(Math.sqrt(sumR / count)).toBeGreaterThan(Math.sqrt(sumL / count) * 1.5);

    const vacCtx = new OfflineAudioContext(2, Math.floor(0.25 * RATE), RATE);
    const vacHandle = startWeatherAudio(vacCtx, {
      volume: 1,
      initialParams: { rainIntensity: 1, airDensity: 0 },
    });
    await vacHandle.ready;
    vacHandle.scheduleThunder(10, 0, 1);
    await vacHandle.stats();
    const vacBuf = await vacCtx.startRendering();
    let maxAbs = 0;
    for (const v of vacBuf.getChannelData(0)) maxAbs = Math.max(maxAbs, Math.abs(v));
    expect(maxAbs).toBe(0);
  });

  it('delivers live thunder arrival caption events and clean stats/stop()', async () => {
    const ctx = await liveContext();
    const events: ThunderArrivalEvent[] = [];
    const handle = startWeatherAudio(ctx, {
      volume: 0.35,
      initialParams: { rainIntensity: 0.5 },
      onThunderArrive: (ev) => events.push(ev),
    });
    await handle.ready;
    handle.scheduleThunder(35, -0.8, 0.9); // ~0.10 s delay
    await sleep(320);
    const s = await handle.stats();
    handle.stop();
    await ctx.close();

    expect(s.blocks).toBeGreaterThan(0);
    expect(s.totalThunderArrived).toBeGreaterThanOrEqual(1);
    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(events[0]?.direction).toBe('left');
    await expect(handle.stats()).rejects.toThrow('not running');
  });
});
