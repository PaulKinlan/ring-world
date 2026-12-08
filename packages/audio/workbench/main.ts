// Audio workbench: preview both the M1 wind skeleton and the procedural ambience bed.
import { emptyViewState, VIEW_SNAPSHOT_BYTES, writeView } from '@arcward/core';
import { createSnapshotBuffer, SnapshotWriter } from '@arcward/transport';
import {
  type AmbienceAudioHandle,
  type AmbienceParams,
  type AudioHandle,
  DEFAULT_AIR_THICKNESS_M,
  startAmbienceAudio,
  startAudio,
  windStrength,
} from '../src/index.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const h = $<HTMLInputElement>('h');
const v = $<HTMLInputElement>('v');
const vol = $<HTMLInputElement>('vol');
const dens = $<HTMLInputElement>('dens');
const shelter = $<HTMLInputElement>('shelter');
const wprox = $<HTMLInputElement>('wprox');
const wflow = $<HTMLInputElement>('wflow');
const wpan = $<HTMLInputElement>('wpan');
const sub = $<HTMLInputElement>('sub');
const wgain = $<HTMLInputElement>('wgain');
const qgain = $<HTMLInputElement>('qgain');
const mono = $<HTMLInputElement>('mono');
const statsEl = $<HTMLPreElement>('stats');

const { shared, buffer } = createSnapshotBuffer(VIEW_SNAPSHOT_BYTES);
const writer = new SnapshotWriter(buffer, { name: 'view' });
const state = emptyViewState();
let ctx: AudioContext | null = null;
let audio: AudioHandle | null = null;
let ambience: AmbienceAudioHandle | null = null;
let pollTimer: ReturnType<typeof setInterval> | undefined;

function readAmbienceSliders(): AmbienceParams {
  const airDensity = Number(dens.value);
  return {
    airDensity,
    airThicknessM: airDensity > 0 ? DEFAULT_AIR_THICKNESS_M : 0,
    shelter: Number(shelter.value),
    waterProximity: Number(wprox.value),
    waterFlow: Number(wflow.value),
    waterPan: Number(wpan.value),
    submerged: Number(sub.value),
    windGain: Number(wgain.value),
    waterGain: Number(qgain.value),
    mono: mono.checked,
  };
}

function write(): void {
  const height = Number(h.value);
  const speed = Number(v.value);
  const params = readAmbienceSliders();
  $<HTMLOutputElement>('h-out').value = String(height);
  $<HTMLOutputElement>('v-out').value = String(speed);
  $<HTMLOutputElement>('vol-out').value = Number(vol.value).toFixed(2);
  $<HTMLOutputElement>('dens-out').value = params.airDensity.toFixed(2);
  $<HTMLOutputElement>('shelter-out').value = params.shelter.toFixed(2);
  $<HTMLOutputElement>('wprox-out').value = params.waterProximity.toFixed(2);
  $<HTMLOutputElement>('wflow-out').value = params.waterFlow.toFixed(2);
  $<HTMLOutputElement>('wpan-out').value = params.waterPan.toFixed(2);
  $<HTMLOutputElement>('sub-out').value = params.submerged.toFixed(2);
  $<HTMLOutputElement>('wgain-out').value = params.windGain.toFixed(2);
  $<HTMLOutputElement>('qgain-out').value = params.waterGain.toFixed(2);

  state.tick++;
  state.h = height;
  state.prevH = height;
  state.prevS = 0;
  state.s = speed / 60;
  writer.write(writeView, state);
  const strength = windStrength(height, speed);
  if (!shared) {
    audio?.override(strength);
    ambience?.setWindOverride(strength);
  }
  ambience?.setParams(params);
}

async function stopActive(): Promise<void> {
  if (pollTimer !== undefined) {
    clearInterval(pollTimer);
    pollTimer = undefined;
  }
  audio?.stop();
  audio = null;
  ambience?.stop();
  ambience = null;
  if (ctx) {
    await ctx.close().catch(() => {});
    ctx = null;
  }
  statsEl.textContent = 'Stopped.';
}

for (const el of [h, v, dens, shelter, wprox, wflow, wpan, sub, wgain, qgain]) el.oninput = write;
mono.onchange = write;
vol.oninput = () => {
  const level = Number(vol.value);
  $<HTMLOutputElement>('vol-out').value = level.toFixed(2);
  audio?.setVolume(level);
  ambience?.setVolume(level);
};
write();

$<HTMLButtonElement>('stop').onclick = () => void stopActive();

$<HTMLButtonElement>('start').onclick = async () => {
  await stopActive();
  ctx = new AudioContext();
  const active = startAudio(ctx, shared ? (buffer as SharedArrayBuffer) : null, {
    volume: Number(vol.value),
  });
  audio = active;
  await active.ready;
  write();
  pollTimer = setInterval(async () => {
    if (audio !== active) return;
    const s = await active.stats();
    statsEl.textContent = JSON.stringify({ mode: 'wind', ...s, isolated: shared }, null, 2);
  }, 500);
};

$<HTMLButtonElement>('start-ambience').onclick = async () => {
  await stopActive();
  ctx = new AudioContext();
  const active = startAmbienceAudio(ctx, shared ? (buffer as SharedArrayBuffer) : null, {
    volume: Number(vol.value),
    initialParams: readAmbienceSliders(),
  });
  ambience = active;
  await active.ready;
  write();
  pollTimer = setInterval(async () => {
    if (ambience !== active) return;
    const s = await active.stats();
    statsEl.textContent = JSON.stringify({ mode: 'ambience', ...s, isolated: shared }, null, 2);
  }, 500);
};
