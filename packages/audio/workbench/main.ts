// Audio workbench: hear the wind follow height and speed without the rest of the game.
import { emptyViewState, VIEW_SNAPSHOT_BYTES, writeView } from '@arcward/core';
import { createSnapshotBuffer, SnapshotWriter } from '@arcward/transport';
import { type AudioHandle, startAudio, windStrength } from '../src/index.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const h = $<HTMLInputElement>('h');
const v = $<HTMLInputElement>('v');
const vol = $<HTMLInputElement>('vol');
const statsEl = $<HTMLPreElement>('stats');

const { shared, buffer } = createSnapshotBuffer(VIEW_SNAPSHOT_BYTES);
const writer = new SnapshotWriter(buffer, { name: 'view' });
const state = emptyViewState();
let audio: AudioHandle | null = null;

function write(): void {
  const height = Number(h.value);
  const speed = Number(v.value);
  $<HTMLOutputElement>('h-out').value = String(height);
  $<HTMLOutputElement>('v-out').value = String(speed);
  state.tick++;
  state.h = height;
  state.prevH = height;
  state.prevS = 0;
  state.s = speed / 60; // metres moved in one 60 Hz tick
  writer.write(writeView, state);
  // Copy mode (page not isolated): the worklet cannot read memory, so tell it the strength.
  if (!shared) audio?.override(windStrength(height, speed));
}

h.oninput = write;
v.oninput = write;
vol.oninput = () => audio?.setVolume(Number(vol.value));
write();

$<HTMLButtonElement>('start').onclick = async () => {
  if (audio) return;
  const ctx = new AudioContext();
  audio = startAudio(ctx, shared ? (buffer as SharedArrayBuffer) : null, {
    volume: Number(vol.value),
  });
  await audio.ready;
  write();
  setInterval(async () => {
    if (!audio) return;
    const s = await audio.stats();
    statsEl.textContent = JSON.stringify({ ...s, isolated: shared }, null, 2);
  }, 500);
};
