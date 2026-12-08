// Soak: run the procedural ambience worklet (`startAmbienceAudio`) for SOAK_S seconds
// (default 300; override with `VITE_SOAK_S=10 pnpm soak`) on a real AudioContext while a 60 Hz
// loop streams both the shared ViewSnapshot and lock-free AmbienceParams updates.
import { emptyViewState, VIEW_SNAPSHOT_BYTES, writeView } from '@arcward/core';
import { createSnapshotBuffer, SnapshotWriter } from '@arcward/transport';
import { expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { startAmbienceAudio } from '../index.ts';

const SOAK_S = Number(import.meta.env.VITE_SOAK_S ?? 300);

it(`plays ${SOAK_S} s of changing procedural ambience without underruns`, {
  timeout: (SOAK_S + 60) * 1000,
}, async () => {
  const { shared, buffer } = createSnapshotBuffer(VIEW_SNAPSHOT_BYTES);
  expect(shared).toBe(true);
  const view = buffer as SharedArrayBuffer;
  const writer = new SnapshotWriter(view, { name: 'view' });
  const state = emptyViewState();

  const button = document.createElement('button');
  button.textContent = 'start ambience soak';
  document.body.append(button);
  const ctx = new AudioContext();
  button.onclick = () => void ctx.resume();
  await userEvent.click(button);
  button.remove();
  await ctx.resume();

  const ambience = startAmbienceAudio(ctx, view, { seed: 0x4152_4357_4152_4401n });
  await ambience.ready;

  let tick = 0;
  const timer = setInterval(() => {
    const t = tick / 60;
    state.tick = ++tick;
    state.prevS = state.s;
    state.prevH = state.h;
    state.h = 1000 + 1000 * Math.sin((2 * Math.PI * t) / 40);
    state.s = (state.s + (25 + 25 * Math.sin((2 * Math.PI * t) / 15)) / 60) % 64;
    if (state.s < state.prevS) state.prevS -= 64;
    writer.write(writeView, state);

    ambience.setParams({
      shelter: 0.5 + 0.5 * Math.sin((2 * Math.PI * t) / 9),
      waterProximity: 0.5 + 0.5 * Math.sin((2 * Math.PI * t) / 7 + 1),
      waterFlow: 0.5 + 0.5 * Math.cos((2 * Math.PI * t) / 11),
      waterPan: Math.sin((2 * Math.PI * t) / 5),
      submerged: Math.sin((2 * Math.PI * t) / 13) > 0.7 ? 1 : 0,
      mono: Math.floor(t / 4) % 2 === 1,
    });
  }, 1000 / 60);

  const at: number[] = [];
  let seen = 0;
  const watch = setInterval(() => {
    const u = ambience.underruns ?? 0;
    for (; seen < u; seen++) at.push(Math.round(ctx.currentTime));
  }, 1000);

  await new Promise((r) => setTimeout(r, SOAK_S * 1000));
  clearInterval(timer);
  clearInterval(watch);
  console.info('[ambience soak] underruns at (s):', JSON.stringify(at));
  const s = await ambience.stats();
  ambience.stop();
  await ctx.close();
  console.info(`[ambience soak] ${SOAK_S} s, rate ${ctx.sampleRate}:`, JSON.stringify(s));

  expect(s.sharedView).toBe(true);
  expect(s.sharedParams).toBe(true);
  expect(s.blocks).toBeGreaterThan(0);
  expect(s.failedViewReads).toBeLessThanOrEqual(Math.ceil(s.viewReads / 1000));
  expect(s.failedParamReads).toBeLessThanOrEqual(Math.ceil(s.paramReads / 1000));
  expect(s.underruns).toBe(0);
});
