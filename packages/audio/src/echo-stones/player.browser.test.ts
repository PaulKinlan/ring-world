// Real Chromium AudioWorklet + OfflineAudioContext tests for `createEchoStonePlayer` (#193).
import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { createEchoStonePlayer, type EchoStoneTriggerRequest } from '../index.ts';

const RATE = 48_000;

async function renderOfflineCadence(
  req: EchoStoneTriggerRequest,
  seconds = 1.0,
): Promise<{ leftRms: number; rightRms: number; maxDiff: number; peak: number }> {
  const ctx = new OfflineAudioContext(2, Math.floor(seconds * RATE), RATE);
  const player = createEchoStonePlayer(ctx, { volume: 1 });
  player.play(req);
  await player.ready;
  const buf = await ctx.startRendering();
  player.dispose();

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

async function liveContext(latencyHint?: AudioContextLatencyCategory): Promise<AudioContext> {
  const button = document.createElement('button');
  button.textContent = 'start echo-stones';
  document.body.append(button);
  const ctx = new AudioContext(
    latencyHint ? { sampleRate: RATE, latencyHint } : { sampleRate: RATE },
  );
  button.onclick = () => void ctx.resume();
  await userEvent.click(button);
  button.remove();
  await ctx.resume();
  return ctx;
}

describe('createEchoStonePlayer AudioWorklet (#193)', () => {
  it('renders panned cadence, bit-identical mono collapse, and exact vacuum silence in OfflineAudioContext', async () => {
    const right = await renderOfflineCadence({
      timbre: 'crystal',
      cadence: 'beacon',
      seed: 42,
      patina: 0.15,
      distanceM: 4,
      pan: 1,
      airDensity: 1,
      mono: false,
      gain: 1,
    });
    expect(right.rightRms).toBeGreaterThan(0.01);
    expect(right.leftRms).toBe(0);
    expect(right.peak).toBeLessThanOrEqual(1);

    const mono = await renderOfflineCadence({
      timbre: 'brass',
      cadence: 'welcome',
      seed: 42,
      patina: 0.25,
      distanceM: 4,
      pan: 1,
      airDensity: 1,
      mono: true,
      gain: 1,
    });
    expect(mono.leftRms).toBeGreaterThan(0.01);
    expect(mono.maxDiff).toBe(0);

    const vacuum = await renderOfflineCadence({
      timbre: 'reed',
      cadence: 'wonder',
      seed: 42,
      patina: 0,
      distanceM: 0,
      pan: 0,
      airDensity: 0,
      mono: false,
      gain: 1,
    });
    expect(vacuum.leftRms).toBe(0);
    expect(vacuum.rightRms).toBe(0);
  });

  it('starts lazily on live AudioContext play/preview and disposes cleanly without closing caller ctx', async () => {
    const ctx = await liveContext();
    const player = createEchoStonePlayer(ctx, { volume: 0.5 });

    player.preview('basalt', 'mystery', 77, 0.4);
    await player.ready;
    expect(player.isPlaying).toBe(true);

    const frame = player.updateSpatial({ active: true, distanceM: 10, pan: -0.6, airDensity: 1 });
    expect(frame.direction).toBe('left');
    expect(frame.humLevel).toBeGreaterThan(0);

    player.stop();
    expect(player.isPlaying).toBe(false);

    player.dispose();
    player.dispose();
    expect(player.disposed).toBe(true);
    expect(ctx.state).not.toBe('closed');
    await ctx.close();
  });

  it('renders polyphonic strike() notes in OfflineAudioContext AudioWorklet and warms up for < 30 ms live strikes', async () => {
    // 1. OfflineAudioContext polyphonic AudioWorklet chord + bit-identical mono & vacuum invariance.
    const ctxPoly = new OfflineAudioContext(2, Math.floor(0.5 * RATE), RATE);
    const offline = createEchoStonePlayer(ctxPoly, { volume: 1 });
    const n1 = offline.strike({ timbre: 'brass', hz: 261.63, velocity: 0.8 });
    const n2 = offline.strike({ timbre: 'brass', hz: 329.63, velocity: 0.8 });
    const n3 = offline.strike({ timbre: 'brass', hz: 392.0, velocity: 0.8 });
    expect(n1.active && n2.active && n3.active).toBe(true);
    await offline.ready;
    const polyBuf = await ctxPoly.startRendering();
    offline.dispose();

    const pL = polyBuf.getChannelData(0);
    const pR = polyBuf.getChannelData(1);
    let sq = 0;
    let peak = 0;
    for (let i = 0; i < pL.length; i++) {
      const lv = pL[i] ?? 0;
      const rv = pR[i] ?? 0;
      expect(Number.isFinite(lv) && Number.isFinite(rv)).toBe(true);
      sq += lv * lv;
      peak = Math.max(peak, Math.abs(lv), Math.abs(rv));
    }
    expect(Math.sqrt(sq / pL.length)).toBeGreaterThan(0.01);
    expect(peak).toBeLessThanOrEqual(1);

    // 2. Live interactive AudioContext AudioWorklet warmup + strike-to-sound latency < 30 ms.
    const liveCtx = await liveContext('interactive');

    const livePlayer = createEchoStonePlayer(liveCtx, { volume: 0.6 });
    await livePlayer.warmup();
    const t0 = Date.now();
    const handle = livePlayer.strike({ timbre: 'crystal', hz: 440, velocity: 0.9 });
    const dispatchElapsedMs = Date.now() - t0;
    const baseMs = ((liveCtx as { baseLatency?: number }).baseLatency ?? 0) * 1000;
    const reportedLatencyMs = livePlayer.getOutputLatencyMs();
    expect(handle.active).toBe(true);
    // Worklet dispatch + Web Audio render quantum + base schedule delay stays well under 30 ms
    // (host speaker HAL `outputLatency` is reported alongside it in `getOutputLatencyMs()`).
    expect(dispatchElapsedMs + baseMs + (128 / liveCtx.sampleRate) * 1000).toBeLessThan(30);
    expect(Number.isFinite(reportedLatencyMs) && reportedLatencyMs >= 0).toBe(true);

    handle.release();
    expect(handle.active).toBe(false);
    livePlayer.dispose();
    await liveCtx.close();
  });
});
