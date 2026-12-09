// Audio workbench: preview M1 wind skeleton, procedural ambience bed, and macro soundscape.
import { emptyViewState, VIEW_SNAPSHOT_BYTES, writeView } from '@arcward/core';
import { createSnapshotBuffer, SnapshotWriter } from '@arcward/transport';
import {
  type AmbienceAudioHandle,
  type AmbienceParams,
  type AudioHandle,
  createSoundscapeCueTracker,
  createStingPlayer,
  DEFAULT_AIR_THICKNESS_M,
  evaluateSoundscapeCues,
  type FootstepAudioHandle,
  type FootstepMaterial,
  ringPaletteFromSeed,
  type SoundscapeAudioHandle,
  type SoundscapeCueEvent,
  type SoundscapeParams,
  type StingCaptionEvent,
  type StingKind,
  type StingPlayer,
  startAmbienceAudio,
  startAudio,
  startFootstepAudio,
  startSoundscapeAudio,
  startWeatherAudio,
  type ThunderArrivalEvent,
  type WeatherAudioHandle,
  type WeatherParams,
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
const rimprox = $<HTMLInputElement>('rimprox');
const rimpan = $<HTMLInputElement>('rimpan');
const highalt = $<HTMLInputElement>('highalt');
const enclosure = $<HTMLInputElement>('enclosure');
const cavedepth = $<HTMLInputElement>('cavedepth');
const dripact = $<HTMLInputElement>('dripact');
const daylight = $<HTMLInputElement>('daylight');
const rimgain = $<HTMLInputElement>('rimgain');
const cavegain = $<HTMLInputElement>('cavegain');
const foliage = $<HTMLInputElement>('foliage');
const chorus = $<HTMLInputElement>('chorus');
const wfprox = $<HTMLInputElement>('wfprox');
const wfpan = $<HTMLInputElement>('wfpan');
const cliffecho = $<HTMLInputElement>('cliffecho');
const hallres = $<HTMLInputElement>('hallres');
const craftair = $<HTMLInputElement>('craftair');
const biomegain = $<HTMLInputElement>('biomegain');
const mono = $<HTMLInputElement>('mono');
const stepMat = $<HTMLSelectElement>('step-mat');
const stepInt = $<HTMLInputElement>('step-int');
const rain = $<HTMLInputElement>('rain');
const stingSeed = $<HTMLInputElement>('sting-seed');
const uiGain = $<HTMLInputElement>('ui-gain');
const musicGain = $<HTMLInputElement>('music-gain');
const statsEl = $<HTMLPreElement>('stats');

const { shared, buffer } = createSnapshotBuffer(VIEW_SNAPSHOT_BYTES);
const writer = new SnapshotWriter(buffer, { name: 'view' });
const state = emptyViewState();
const cueTracker = createSoundscapeCueTracker();
let lastCue: SoundscapeCueEvent | null = null;
let lastThunder: ThunderArrivalEvent | null = null;
let lastStingCaption: StingCaptionEvent | null = null;
let stepFoot: -1 | 1 = -1;
let ctx: AudioContext | null = null;
let audio: AudioHandle | null = null;
let ambience: AmbienceAudioHandle | null = null;
let soundscape: SoundscapeAudioHandle | null = null;
let footsteps: FootstepAudioHandle | null = null;
let weather: WeatherAudioHandle | null = null;
let stings: StingPlayer | null = null;
let pollTimer: ReturnType<typeof setInterval> | undefined;
let transitionSeq = 0;
let pendingClose: Promise<void> = Promise.resolve();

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

function readSoundscapeSliders(): SoundscapeParams {
  return {
    ...readAmbienceSliders(),
    rimProximity: Number(rimprox.value),
    rimPan: Number(rimpan.value),
    highAltitude: Number(highalt.value),
    enclosure: Number(enclosure.value),
    caveDepth: Number(cavedepth.value),
    dripActivity: Number(dripact.value),
    daylight: Number(daylight.value),
    rimGain: Number(rimgain.value),
    caveGain: Number(cavegain.value),
    foliageRustle: Number(foliage.value),
    biomeChorus: Number(chorus.value),
    waterfallProximity: Number(wfprox.value),
    waterfallPan: Number(wfpan.value),
    cliffEcho: Number(cliffecho.value),
    hallResonance: Number(hallres.value),
    craftAirspeed: Number(craftair.value),
    biomeGain: Number(biomegain.value),
  };
}

function readWeatherSliders(): WeatherParams {
  const airDensity = Number(dens.value);
  return {
    rainIntensity: Number(rain.value),
    shelter: Number(shelter.value),
    submerged: Number(sub.value),
    airDensity,
    airThicknessM: airDensity > 0 ? DEFAULT_AIR_THICKNESS_M : 0,
    heightM: Number(h.value),
    rainGain: 1,
    thunderGain: 1,
    mono: mono.checked,
  };
}

function write(): void {
  const height = Number(h.value);
  const speed = Number(v.value);
  const params = readSoundscapeSliders();
  const weatherParams = readWeatherSliders();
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
  $<HTMLOutputElement>('rimprox-out').value = params.rimProximity.toFixed(2);
  $<HTMLOutputElement>('rimpan-out').value = params.rimPan.toFixed(2);
  $<HTMLOutputElement>('highalt-out').value = params.highAltitude.toFixed(2);
  $<HTMLOutputElement>('enclosure-out').value = params.enclosure.toFixed(2);
  $<HTMLOutputElement>('cavedepth-out').value = params.caveDepth.toFixed(2);
  $<HTMLOutputElement>('dripact-out').value = params.dripActivity.toFixed(2);
  $<HTMLOutputElement>('daylight-out').value = params.daylight.toFixed(2);
  $<HTMLOutputElement>('rimgain-out').value = params.rimGain.toFixed(2);
  $<HTMLOutputElement>('cavegain-out').value = params.caveGain.toFixed(2);
  $<HTMLOutputElement>('foliage-out').value = params.foliageRustle.toFixed(2);
  $<HTMLOutputElement>('chorus-out').value = params.biomeChorus.toFixed(2);
  $<HTMLOutputElement>('wfprox-out').value = params.waterfallProximity.toFixed(2);
  $<HTMLOutputElement>('wfpan-out').value = params.waterfallPan.toFixed(2);
  $<HTMLOutputElement>('cliffecho-out').value = params.cliffEcho.toFixed(2);
  $<HTMLOutputElement>('hallres-out').value = params.hallResonance.toFixed(2);
  $<HTMLOutputElement>('craftair-out').value = params.craftAirspeed.toFixed(2);
  $<HTMLOutputElement>('biomegain-out').value = params.biomeGain.toFixed(2);
  $<HTMLOutputElement>('step-int-out').value = Number(stepInt.value).toFixed(2);
  $<HTMLOutputElement>('rain-out').value = weatherParams.rainIntensity.toFixed(2);
  const seedVal = Number(stingSeed.value) || 0;
  const palette = ringPaletteFromSeed(seedVal);
  $<HTMLOutputElement>('sting-palette').value =
    `${palette.modeName} (${palette.rootHz.toFixed(1)} Hz)`;
  $<HTMLOutputElement>('ui-gain-out').value = Number(uiGain.value).toFixed(2);
  $<HTMLOutputElement>('music-gain-out').value = Number(musicGain.value).toFixed(2);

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
    soundscape?.setWindOverride(strength);
  }
  ambience?.setParams(params);
  soundscape?.setParams(params);
  footsteps?.setParams({
    airDensity: params.airDensity,
    airThicknessM: params.airThicknessM,
    heightM: height,
    mono: params.mono,
  });
  weather?.setParams(weatherParams);
  if (stings) {
    stings.setSeed(seedVal);
    stings.setUiGain(Number(uiGain.value));
    stings.setMusicGain(Number(musicGain.value));
    stings.setMono(mono.checked);
  }
  const emitted = evaluateSoundscapeCues(cueTracker, params, performance.now());
  if (emitted.length > 0) lastCue = emitted[emitted.length - 1] ?? lastCue;
}

function teardownActive(): Promise<void> {
  if (pollTimer !== undefined) {
    clearInterval(pollTimer);
    pollTimer = undefined;
  }
  const prevAudio = audio;
  audio = null;
  const prevAmbience = ambience;
  ambience = null;
  const prevSoundscape = soundscape;
  soundscape = null;
  const prevFootsteps = footsteps;
  footsteps = null;
  const prevWeather = weather;
  weather = null;
  const prevStings = stings;
  stings = null;
  const closing = ctx;
  ctx = null;
  prevAudio?.stop();
  prevAmbience?.stop();
  prevSoundscape?.stop();
  prevFootsteps?.stop();
  prevWeather?.stop();
  prevStings?.dispose();
  if (closing) {
    pendingClose = pendingClose.then(() => closing.close().catch(() => {}));
  }
  return pendingClose;
}

async function stopActive(): Promise<void> {
  const seq = ++transitionSeq;
  await teardownActive();
  if (seq === transitionSeq) statsEl.textContent = 'Stopped.';
}

async function launchMode(mode: 'wind' | 'ambience' | 'soundscape'): Promise<void> {
  const seq = ++transitionSeq;
  await teardownActive();
  if (seq !== transitionSeq) return;

  const localCtx = new AudioContext();
  ctx = localCtx;
  const view = shared ? (buffer as SharedArrayBuffer) : null;
  const volume = Number(vol.value);
  const active =
    mode === 'wind'
      ? startAudio(localCtx, view, { volume })
      : mode === 'ambience'
        ? startAmbienceAudio(localCtx, view, { volume, initialParams: readAmbienceSliders() })
        : startSoundscapeAudio(localCtx, view, {
            volume,
            initialParams: readSoundscapeSliders(),
          });
  if (mode === 'wind') audio = active as AudioHandle;
  else if (mode === 'ambience') ambience = active as AmbienceAudioHandle;
  else soundscape = active as SoundscapeAudioHandle;

  const activeSteps = startFootstepAudio(localCtx, {
    volume,
    initialParams: {
      airDensity: Number(dens.value),
      airThicknessM: Number(dens.value) > 0 ? DEFAULT_AIR_THICKNESS_M : 0,
      heightM: Number(h.value),
      mono: mono.checked,
    },
  });
  footsteps = activeSteps;
  void activeSteps.ready.catch(() => {
    if (footsteps === activeSteps) {
      footsteps = null;
      activeSteps.stop();
    }
  });

  const activeWeather = startWeatherAudio(localCtx, {
    volume,
    initialParams: readWeatherSliders(),
    onThunderArrive: (ev) => {
      lastThunder = ev;
    },
  });
  weather = activeWeather;
  void activeWeather.ready.catch(() => {
    if (weather === activeWeather) {
      weather = null;
      activeWeather.stop();
    }
  });

  const activeStings = createStingPlayer(localCtx, {
    seed: Number(stingSeed.value) || 0,
    initialParams: {
      uiGain: Number(uiGain.value),
      musicGain: Number(musicGain.value),
      mono: mono.checked,
    },
    onCaption: (ev) => {
      lastStingCaption = ev;
    },
  });
  stings = activeStings;

  try {
    await active.ready;
  } catch (err: unknown) {
    if (seq === transitionSeq) {
      await teardownActive();
      if (seq === transitionSeq) statsEl.textContent = `Failed to start: ${String(err)}`;
    } else {
      active.stop();
      activeSteps.stop();
      activeWeather.stop();
      activeStings.dispose();
      pendingClose = pendingClose.then(() => localCtx.close().catch(() => {}));
    }
    return;
  }

  if (seq !== transitionSeq) {
    active.stop();
    activeSteps.stop();
    activeWeather.stop();
    activeStings.dispose();
    pendingClose = pendingClose.then(() => localCtx.close().catch(() => {}));
    return;
  }

  write();
  pollTimer = setInterval(async () => {
    if (seq !== transitionSeq) return;
    try {
      const s = await active.stats();
      if (seq === transitionSeq) {
        statsEl.textContent = JSON.stringify(
          { mode, ...s, isolated: shared, lastCue, lastThunder, lastStingCaption },
          null,
          2,
        );
      }
    } catch {
      // Stopped while stats request was in flight.
    }
  }, 500);
}

for (const el of [
  h,
  v,
  dens,
  shelter,
  wprox,
  wflow,
  wpan,
  sub,
  wgain,
  qgain,
  rimprox,
  rimpan,
  highalt,
  enclosure,
  cavedepth,
  dripact,
  daylight,
  rimgain,
  cavegain,
  foliage,
  chorus,
  wfprox,
  wfpan,
  cliffecho,
  hallres,
  craftair,
  biomegain,
  stepInt,
  rain,
  stingSeed,
  uiGain,
  musicGain,
]) {
  el.oninput = write;
}
mono.onchange = write;
vol.oninput = () => {
  const level = Number(vol.value);
  $<HTMLOutputElement>('vol-out').value = level.toFixed(2);
  audio?.setVolume(level);
  ambience?.setVolume(level);
  soundscape?.setVolume(level);
  footsteps?.setVolume(level);
  weather?.setVolume(level);
};
write();

$<HTMLButtonElement>('stop').onclick = () => void stopActive();
$<HTMLButtonElement>('start').onclick = () => void launchMode('wind');
$<HTMLButtonElement>('start-ambience').onclick = () => void launchMode('ambience');
$<HTMLButtonElement>('start-soundscape').onclick = () => void launchMode('soundscape');
$<HTMLButtonElement>('step-once').onclick = () => {
  const mat = stepMat.value as FootstepMaterial;
  const pan = stepFoot * 0.14;
  stepFoot = stepFoot === -1 ? 1 : -1;
  footsteps?.trigger(mat, 'step', Number(stepInt.value), pan);
};
$<HTMLButtonElement>('step-land').onclick = () => {
  const mat = stepMat.value as FootstepMaterial;
  footsteps?.trigger(mat, 'land', Number(stepInt.value), 0);
};
$<HTMLButtonElement>('thunder-near').onclick = () => weather?.scheduleThunder(500, -0.35, 0.95);
$<HTMLButtonElement>('thunder-mid').onclick = () => weather?.scheduleThunder(3_000, 0.5, 0.85);
$<HTMLButtonElement>('thunder-far').onclick = () => weather?.scheduleThunder(10_000, -0.6, 0.9);

function playSting(kind: StingKind): void {
  if (!stings) {
    // Allow standalone auditioning of stings even before starting wind/ambience/soundscape.
    stings = createStingPlayer(ctx, {
      seed: Number(stingSeed.value) || 0,
      initialParams: {
        uiGain: Number(uiGain.value),
        musicGain: Number(musicGain.value),
        mono: mono.checked,
      },
      onCaption: (ev) => {
        lastStingCaption = ev;
      },
    });
  }
  stings.play(kind);
}

$<HTMLButtonElement>('sting-click').onclick = () => playSting('ui-click');
$<HTMLButtonElement>('sting-tick').onclick = () => playSting('survey-tick');
$<HTMLButtonElement>('sting-wp').onclick = () => playSting('waypoint-lock');
$<HTMLButtonElement>('sting-disc').onclick = () => playSting('discovery');
$<HTMLButtonElement>('sting-dawn').onclick = () => playSting('dawn');
$<HTMLButtonElement>('sting-arch').onclick = () => playSting('arch-reveal');
