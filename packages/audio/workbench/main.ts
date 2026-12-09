// Audio workbench: preview M1 wind skeleton, procedural ambience bed, and macro soundscape.
import { type CraftTier, emptyViewState, VIEW_SNAPSHOT_BYTES, writeView } from '@arcward/core';
import { createSnapshotBuffer, SnapshotWriter } from '@arcward/transport';
import {
  type AmbienceAudioHandle,
  type AmbienceParams,
  type AmbientMusicController,
  type AudioHandle,
  type BuildingAudioCueEvent,
  type BuildingAudioHandle,
  type BuildingAudioParams,
  type BuildingPartAudioKind,
  type ChimeAudioHandle,
  type ChimeMaterial,
  type ChimeParams,
  type ChimeScale,
  type CraftAudioController,
  type CraftAudioParams,
  createAmbientMusicController,
  createCraftAudioController,
  createEchoStonePlayer,
  createFaunaAudioController,
  createSoundscapeCueTracker,
  createStingPlayer,
  createSystemSpaceAudioController,
  DEFAULT_AIR_THICKNESS_M,
  type EchoCadence,
  type EchoStonePlayer,
  type EchoTimbre,
  evaluateSoundscapeCues,
  type FaunaAudioController,
  type FaunaAudioParams,
  type FaunaCallKind,
  type FaunaCueEvent,
  type FootstepAudioHandle,
  type FootstepMaterial,
  type MusicBloomKind,
  resolveChimeMaterialId,
  resolveChimeScaleId,
  ringPaletteFromSeed,
  type SoundscapeAudioHandle,
  type SoundscapeCueEvent,
  type SoundscapeParams,
  type StingCaptionEvent,
  type StingKind,
  type StingPlayer,
  type SurvivalAudioCueEvent,
  type SurvivalAudioHandle,
  type SurvivalAudioParams,
  type SurvivalCueKind,
  type SystemSpaceAudioController,
  type SystemSpaceAudioEventKind,
  type SystemSpaceAudioParams,
  type SystemSpaceAudioPhase,
  type SystemSpaceCueEvent,
  startAmbienceAudio,
  startAudio,
  startBuildingAudio,
  startChimeAudio,
  startFootstepAudio,
  startSoundscapeAudio,
  startSurvivalAudio,
  startTransitAudio,
  startWeatherAudio,
  type ThunderArrivalEvent,
  type TransitAudioCueEvent,
  type TransitAudioCueKind,
  type TransitAudioHandle,
  type TransitAudioParams,
  type TransitStationAudioKind,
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
const faunaDensity = $<HTMLInputElement>('fauna-density');
const faunaEcology = $<HTMLInputElement>('fauna-ecology');
const faunaBirds = $<HTMLInputElement>('fauna-birds');
const faunaInsects = $<HTMLInputElement>('fauna-insects');
const faunaGliders = $<HTMLInputElement>('fauna-gliders');
const faunaHerds = $<HTMLInputElement>('fauna-herds');
const faunaDawn = $<HTMLInputElement>('fauna-dawn');
const faunaGain = $<HTMLInputElement>('fauna-gain');
const bldActive = $<HTMLInputElement>('bld-active');
const bldPart = $<HTMLSelectElement>('bld-part');
const bldWind = $<HTMLInputElement>('bld-wind');
const bldEnclosure = $<HTMLInputElement>('bld-enclosure');
const bldBeacon = $<HTMLInputElement>('bld-beacon');
const sysActive = $<HTMLInputElement>('sys-active');
const sysPhase = $<HTMLSelectElement>('sys-phase');
const sysPressurized = $<HTMLInputElement>('sys-pressurized');
const sysCabin = $<HTMLInputElement>('sys-cabin');
const sysLaunch = $<HTMLInputElement>('sys-launch');
const sysSpeed = $<HTMLInputElement>('sys-speed');
const sysPlasma = $<HTMLInputElement>('sys-plasma');
const trnActive = $<HTMLInputElement>('trn-active');
const trnRiding = $<HTMLInputElement>('trn-riding');
const trnStation = $<HTMLSelectElement>('trn-station');
const trnSpeed = $<HTMLInputElement>('trn-speed');
const trnViaduct = $<HTMLInputElement>('trn-viaduct');
const trnTunnel = $<HTMLInputElement>('trn-tunnel');
const trnRim = $<HTMLInputElement>('trn-rim');
const trnPan = $<HTMLInputElement>('trn-pan');
const srvActive = $<HTMLInputElement>('srv-active');
const srvPressurized = $<HTMLInputElement>('srv-pressurized');
const srvShelter = $<HTMLInputElement>('srv-shelter');
const srvWarmth = $<HTMLInputElement>('srv-warmth');
const srvExertion = $<HTMLInputElement>('srv-exertion');
const srvOxygen = $<HTMLInputElement>('srv-oxygen');
const crfTier = $<HTMLSelectElement>('crf-tier');
const crfBoost = $<HTMLInputElement>('crf-boost');
const crfWater = $<HTMLInputElement>('crf-water');
const crfSpeed = $<HTMLInputElement>('crf-speed');
const crfAlt = $<HTMLInputElement>('crf-alt');
const crfEnergy = $<HTMLInputElement>('crf-energy');
const crfRoll = $<HTMLInputElement>('crf-roll');
const crfGain = $<HTMLInputElement>('crf-gain');
const chmActive = $<HTMLInputElement>('chm-active');
const chmScale = $<HTMLSelectElement>('chm-scale');
const chmMaterial = $<HTMLSelectElement>('chm-material');
const chmWind = $<HTMLInputElement>('chm-wind');
const chmGust = $<HTMLInputElement>('chm-gust');
const chmPan = $<HTMLInputElement>('chm-pan');
const chmGain = $<HTMLInputElement>('chm-gain');
const echTimbre = $<HTMLSelectElement>('ech-timbre');
const echCadence = $<HTMLSelectElement>('ech-cadence');
const echPatina = $<HTMLInputElement>('ech-patina');
const echDist = $<HTMLInputElement>('ech-dist');
const echPan = $<HTMLInputElement>('ech-pan');
const statsEl = $<HTMLPreElement>('stats');

const { shared, buffer } = createSnapshotBuffer(VIEW_SNAPSHOT_BYTES);
const writer = new SnapshotWriter(buffer, { name: 'view' });
const state = emptyViewState();
const cueTracker = createSoundscapeCueTracker();
let lastCue: SoundscapeCueEvent | null = null;
let lastThunder: ThunderArrivalEvent | null = null;
let lastStingCaption: StingCaptionEvent | null = null;
let lastFaunaCue: FaunaCueEvent | null = null;
let lastBuildingCue: BuildingAudioCueEvent | null = null;
let lastTransitCue: TransitAudioCueEvent | null = null;
let lastSurvivalCue: SurvivalAudioCueEvent | null = null;
let lastSystemSpaceCue: SystemSpaceCueEvent | null = null;
let stepFoot: -1 | 1 = -1;
let ctx: AudioContext | null = null;
let audio: AudioHandle | null = null;
let ambience: AmbienceAudioHandle | null = null;
let soundscape: SoundscapeAudioHandle | null = null;
let footsteps: FootstepAudioHandle | null = null;
let weather: WeatherAudioHandle | null = null;
let stings: StingPlayer | null = null;
let fauna: FaunaAudioController | null = null;
let building: BuildingAudioHandle | null = null;
let transit: TransitAudioHandle | null = null;
let survival: SurvivalAudioHandle | null = null;
let systemSpace: SystemSpaceAudioController | null = null;
let craft: CraftAudioController | null = null;
let chimes: ChimeAudioHandle | null = null;
let echoStones: EchoStonePlayer | null = null;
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

function readFaunaSliders(): FaunaAudioParams {
  const airDensity = Number(dens.value);
  return {
    faunaDensity: Number(faunaDensity.value),
    ecologyHealth: Number(faunaEcology.value),
    birdActivity: Number(faunaBirds.value),
    insectActivity: Number(faunaInsects.value),
    gliderActivity: Number(faunaGliders.value),
    gliderPan: 0.25,
    herdProximity: Number(faunaHerds.value),
    herdPan: -0.2,
    daylight: Number(daylight.value),
    dawnDuskFactor: Number(faunaDawn.value),
    shelter: Number(shelter.value),
    submerged: Number(sub.value),
    airDensity,
    airThicknessM: airDensity > 0 ? DEFAULT_AIR_THICKNESS_M : 0,
    heightM: Number(h.value),
    faunaGain: Number(faunaGain.value),
    mono: mono.checked,
  };
}

function readBuildingSliders(): BuildingAudioParams {
  return {
    windStrength: Number(bldWind.value),
    shelterEnclosure: Number(bldEnclosure.value),
    beaconWarmth: Number(bldBeacon.value),
    airDensity: Number(dens.value),
    mono: mono.checked,
  };
}

function readTransitSliders(): TransitAudioParams {
  return {
    active: trnActive.checked,
    riding: trnRiding.checked,
    speedNormalized: Number(trnSpeed.value),
    viaductExposure: Number(trnViaduct.value),
    tunnelMix: Number(trnTunnel.value),
    rimExpress: Number(trnRim.value),
    directionPan: Number(trnPan.value),
    airDensity: Number(dens.value),
    mono: mono.checked,
  };
}

function readSurvivalSliders(): SurvivalAudioParams {
  return {
    airDensity: Number(dens.value),
    pressurized: srvPressurized.checked,
    shelterEnclosure: Number(srvShelter.value),
    warmth: Number(srvWarmth.value),
    exertion: Number(srvExertion.value),
    oxygen: Number(srvOxygen.value),
    mono: mono.checked,
  };
}

function readSystemSpaceSliders(): SystemSpaceAudioParams {
  const phase = sysPhase.value as SystemSpaceAudioPhase;
  return {
    active: sysActive.checked,
    phase,
    phaseProgress: phase === 'launching' || phase === 'returning' ? 0.5 : 0,
    cabinPressurized: sysPressurized.checked,
    cabinLevel: Number(sysCabin.value),
    launchDrive: Number(sysLaunch.value),
    launchSpeedFactor: Number(sysSpeed.value),
    returnPlasma: Number(sysPlasma.value),
    airDensity: Number(dens.value),
    dockPan: 0,
    masterGain: 0.75,
    mono: mono.checked,
  };
}

function readCraftSliders(): CraftAudioParams {
  const tier = crfTier.value as CraftTier;
  return {
    tier,
    mounted: tier === 'flycycle' || tier === 'ship',
    speedMps: Number(crfSpeed.value),
    altAglM: Number(crfAlt.value),
    energy: Number(crfEnergy.value),
    boostActive: crfBoost.checked,
    overWater: crfWater.checked,
    airDensity: Number(dens.value),
    rollRad: Number(crfRoll.value),
    mono: mono.checked,
    gain: Number(crfGain.value),
  };
}

function readChimeSliders(): ChimeParams {
  const seed = Number(stingSeed.value) || 42;
  return {
    scaleId: resolveChimeScaleId(chmScale.value as ChimeScale),
    materialId: resolveChimeMaterialId(chmMaterial.value as ChimeMaterial),
    gain: chmActive.checked ? Number(chmGain.value) : 0,
    pan: Number(chmPan.value),
    windStrength: Number(chmWind.value),
    gustStrength: Number(chmGust.value),
    seed: seed === 0 ? 42 : seed,
    mono: mono.checked,
  };
}

function readEchoSpatialSliders() {
  return {
    distanceM: Number(echDist.value),
    pan: Number(echPan.value),
    airDensity: Number(dens.value),
    patina: Number(echPatina.value),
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
  const faunaParams = readFaunaSliders();
  $<HTMLOutputElement>('fauna-density-out').value = faunaParams.faunaDensity.toFixed(2);
  $<HTMLOutputElement>('fauna-ecology-out').value = faunaParams.ecologyHealth.toFixed(2);
  $<HTMLOutputElement>('fauna-birds-out').value = faunaParams.birdActivity.toFixed(2);
  $<HTMLOutputElement>('fauna-insects-out').value = faunaParams.insectActivity.toFixed(2);
  $<HTMLOutputElement>('fauna-gliders-out').value = faunaParams.gliderActivity.toFixed(2);
  $<HTMLOutputElement>('fauna-herds-out').value = faunaParams.herdProximity.toFixed(2);
  $<HTMLOutputElement>('fauna-dawn-out').value = faunaParams.dawnDuskFactor.toFixed(2);
  $<HTMLOutputElement>('fauna-gain-out').value = faunaParams.faunaGain.toFixed(2);
  const bldParams = readBuildingSliders();
  $<HTMLOutputElement>('bld-wind-out').value = bldParams.windStrength.toFixed(2);
  $<HTMLOutputElement>('bld-enclosure-out').value = bldParams.shelterEnclosure.toFixed(2);
  $<HTMLOutputElement>('bld-beacon-out').value = bldParams.beaconWarmth.toFixed(2);
  const trnParams = readTransitSliders();
  $<HTMLOutputElement>('trn-speed-out').value = trnParams.speedNormalized.toFixed(2);
  $<HTMLOutputElement>('trn-viaduct-out').value = trnParams.viaductExposure.toFixed(2);
  $<HTMLOutputElement>('trn-tunnel-out').value = trnParams.tunnelMix.toFixed(2);
  $<HTMLOutputElement>('trn-rim-out').value = trnParams.rimExpress.toFixed(2);
  $<HTMLOutputElement>('trn-pan-out').value = trnParams.directionPan.toFixed(2);
  const srvParams = readSurvivalSliders();
  $<HTMLOutputElement>('srv-shelter-out').value = srvParams.shelterEnclosure.toFixed(2);
  $<HTMLOutputElement>('srv-warmth-out').value = srvParams.warmth.toFixed(2);
  $<HTMLOutputElement>('srv-exertion-out').value = srvParams.exertion.toFixed(2);
  $<HTMLOutputElement>('srv-oxygen-out').value = srvParams.oxygen.toFixed(2);
  const sysParams = readSystemSpaceSliders();
  $<HTMLOutputElement>('sys-cabin-out').value = sysParams.cabinLevel.toFixed(2);
  $<HTMLOutputElement>('sys-launch-out').value = sysParams.launchDrive.toFixed(2);
  $<HTMLOutputElement>('sys-speed-out').value = sysParams.launchSpeedFactor.toFixed(2);
  $<HTMLOutputElement>('sys-plasma-out').value = sysParams.returnPlasma.toFixed(2);
  const crfParams = readCraftSliders();
  $<HTMLOutputElement>('crf-speed-out').value = String(crfParams.speedMps);
  $<HTMLOutputElement>('crf-alt-out').value = crfParams.altAglM.toFixed(1);
  $<HTMLOutputElement>('crf-energy-out').value = crfParams.energy.toFixed(2);
  $<HTMLOutputElement>('crf-roll-out').value = crfParams.rollRad.toFixed(2);
  $<HTMLOutputElement>('crf-gain-out').value = crfParams.gain.toFixed(2);
  const chmParams = readChimeSliders();
  $<HTMLOutputElement>('chm-wind-out').value = chmParams.windStrength.toFixed(2);
  $<HTMLOutputElement>('chm-gust-out').value = chmParams.gustStrength.toFixed(2);
  $<HTMLOutputElement>('chm-pan-out').value = chmParams.pan.toFixed(2);
  $<HTMLOutputElement>('chm-gain-out').value = Number(chmGain.value).toFixed(2);
  const echoSpatial = readEchoSpatialSliders();
  $<HTMLOutputElement>('ech-patina-out').value = echoSpatial.patina.toFixed(2);
  $<HTMLOutputElement>('ech-dist-out').value = String(echoSpatial.distanceM);
  $<HTMLOutputElement>('ech-pan-out').value = echoSpatial.pan.toFixed(2);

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
  const nowMs = performance.now();
  fauna?.update(faunaParams, nowMs);
  if (building) {
    building.setActive(bldActive.checked);
    building.setParams(bldParams);
  }
  if (transit) {
    transit.setActive(trnActive.checked);
    transit.setParams(trnParams);
  }
  if (survival) {
    survival.setActive(srvActive.checked);
    survival.setParams(srvParams);
  }
  if (systemSpace) {
    systemSpace.setSeed(seedVal);
    systemSpace.update(sysParams, nowMs);
  }
  craft?.update(crfParams);
  chimes?.setParams(chmParams);
  echoStones?.updateSpatial(echoSpatial);
  const emitted = evaluateSoundscapeCues(cueTracker, params, nowMs);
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
  const prevFauna = fauna;
  fauna = null;
  const prevBuilding = building;
  building = null;
  const prevTransit = transit;
  transit = null;
  const prevSurvival = survival;
  survival = null;
  const prevSystemSpace = systemSpace;
  systemSpace = null;
  const prevCraft = craft;
  craft = null;
  const prevChimes = chimes;
  chimes = null;
  const prevEchoStones = echoStones;
  echoStones = null;
  const closing = ctx;
  ctx = null;
  prevAudio?.stop();
  prevAmbience?.stop();
  prevSoundscape?.stop();
  prevFootsteps?.stop();
  prevWeather?.stop();
  prevStings?.dispose();
  prevFauna?.dispose();
  prevBuilding?.stop();
  prevTransit?.stop();
  prevSurvival?.stop();
  prevSystemSpace?.dispose();
  prevCraft?.dispose();
  prevChimes?.stop();
  prevEchoStones?.dispose();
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

  const activeFauna = createFaunaAudioController(localCtx, {
    volume,
    seed: Number(stingSeed.value) || 0,
    onCue: (cue) => {
      lastFaunaCue = cue;
    },
  });
  activeFauna.unlock();
  fauna = activeFauna;

  const activeBuilding = startBuildingAudio(localCtx, {
    volume,
    seed: Number(stingSeed.value) || 0,
    active: bldActive.checked,
    initialParams: readBuildingSliders(),
    onCue: (cue) => {
      lastBuildingCue = cue;
    },
  });
  building = activeBuilding;
  void activeBuilding.ready.catch(() => {
    if (building === activeBuilding) {
      building = null;
      activeBuilding.stop();
    }
  });

  const activeTransit = startTransitAudio(localCtx, {
    volume,
    seed: Number(stingSeed.value) || 0,
    active: trnActive.checked,
    initialParams: readTransitSliders(),
    onCue: (cue) => {
      lastTransitCue = cue;
    },
  });
  transit = activeTransit;
  void activeTransit.ready.catch(() => {
    if (transit === activeTransit) {
      transit = null;
      activeTransit.stop();
    }
  });

  const activeSurvival = startSurvivalAudio(localCtx, {
    volume,
    seed: Number(stingSeed.value) || 0,
    active: srvActive.checked,
    initialParams: readSurvivalSliders(),
    onCue: (cue) => {
      lastSurvivalCue = cue;
    },
  });
  survival = activeSurvival;
  void activeSurvival.ready.catch(() => {
    if (survival === activeSurvival) {
      survival = null;
      activeSurvival.stop();
    }
  });

  const activeSystemSpace = createSystemSpaceAudioController(localCtx, {
    volume,
    seed: Number(stingSeed.value) || 0,
    onCue: (cue) => {
      lastSystemSpaceCue = cue;
    },
  });
  activeSystemSpace.unlock();
  systemSpace = activeSystemSpace;

  const activeCraft = createCraftAudioController(localCtx, { volume });
  activeCraft.unlock();
  activeCraft.update(readCraftSliders());
  craft = activeCraft;

  const activeChimes = startChimeAudio(localCtx, {
    volume,
    initialParams: readChimeSliders(),
  });
  chimes = activeChimes;
  void activeChimes.ready.catch(() => {
    if (chimes === activeChimes) {
      chimes = null;
      activeChimes.stop();
    }
  });

  const activeEchoStones = createEchoStonePlayer(localCtx, { volume });
  echoStones = activeEchoStones;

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
      activeFauna.dispose();
      activeBuilding.stop();
      activeTransit.stop();
      activeSurvival.stop();
      activeSystemSpace.dispose();
      activeCraft.dispose();
      activeChimes.stop();
      activeEchoStones.dispose();
      pendingClose = pendingClose.then(() => localCtx.close().catch(() => {}));
    }
    return;
  }

  if (seq !== transitionSeq) {
    active.stop();
    activeSteps.stop();
    activeWeather.stop();
    activeStings.dispose();
    activeFauna.dispose();
    activeBuilding.stop();
    activeTransit.stop();
    activeSurvival.stop();
    activeSystemSpace.dispose();
    activeCraft.dispose();
    activeChimes.stop();
    activeEchoStones.dispose();
    pendingClose = pendingClose.then(() => localCtx.close().catch(() => {}));
    return;
  }

  write();
  pollTimer = setInterval(async () => {
    if (seq === transitionSeq) {
      try {
        const s = await active.stats();
        if (seq === transitionSeq) {
          statsEl.textContent = JSON.stringify(
            {
              mode,
              ...s,
              isolated: shared,
              lastCue,
              lastThunder,
              lastStingCaption,
              lastFaunaCue,
              lastBuildingCue,
              lastTransitCue,
              lastSurvivalCue,
              lastSystemSpaceCue,
              craftFrame: craft?.getFrame() ?? null,
              echoFrame: echoStones?.getFrame() ?? null,
            },
            null,
            2,
          );
        }
      } catch {
        // Stopped while stats request was in flight.
      }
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
  faunaDensity,
  faunaEcology,
  faunaBirds,
  faunaInsects,
  faunaGliders,
  faunaHerds,
  faunaDawn,
  faunaGain,
  bldWind,
  bldEnclosure,
  bldBeacon,
  trnSpeed,
  trnViaduct,
  trnTunnel,
  trnRim,
  trnPan,
  srvShelter,
  srvWarmth,
  srvExertion,
  srvOxygen,
  sysCabin,
  sysLaunch,
  sysSpeed,
  sysPlasma,
  crfSpeed,
  crfAlt,
  crfEnergy,
  crfRoll,
  crfGain,
  chmWind,
  chmGust,
  chmPan,
  chmGain,
  echPatina,
  echDist,
  echPan,
]) {
  el.oninput = write;
}
for (const toggle of [
  mono,
  bldActive,
  trnActive,
  trnRiding,
  trnStation,
  srvActive,
  srvPressurized,
  sysActive,
  sysPressurized,
  sysPhase,
  crfTier,
  crfBoost,
  crfWater,
  chmActive,
  chmScale,
  chmMaterial,
  echTimbre,
  echCadence,
]) {
  toggle.onchange = write;
}
vol.oninput = () => {
  const level = Number(vol.value);
  $<HTMLOutputElement>('vol-out').value = level.toFixed(2);
  audio?.setVolume(level);
  ambience?.setVolume(level);
  soundscape?.setVolume(level);
  footsteps?.setVolume(level);
  weather?.setVolume(level);
  fauna?.setVolume(level);
  building?.setVolume(level);
  transit?.setVolume(level);
  survival?.setVolume(level);
  systemSpace?.setVolume(level);
  craft?.setVolume(level);
  chimes?.setVolume(level);
  echoStones?.setVolume(level);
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

function renderStatsSnapshot(tag: string): void {
  statsEl.textContent = JSON.stringify(
    {
      action: tag,
      lastCue,
      lastThunder,
      lastStingCaption,
      lastFaunaCue,
      lastBuildingCue,
      lastTransitCue,
      lastSurvivalCue,
      lastSystemSpaceCue,
      craftFrame: craft?.getFrame() ?? null,
      echoFrame: echoStones?.getFrame() ?? null,
    },
    null,
    2,
  );
}

function ensureStandaloneControllers(): void {
  if (!ctx && typeof AudioContext === 'function') {
    try {
      ctx = new AudioContext();
    } catch {
      ctx = null;
    }
  }
  if (!fauna) {
    fauna = createFaunaAudioController(ctx, {
      volume: Number(vol.value),
      seed: Number(stingSeed.value) || 0,
      onCue: (cue) => {
        lastFaunaCue = cue;
      },
    });
  }
  fauna.unlock();
  fauna.update(readFaunaSliders(), performance.now());

  if (!building && ctx) {
    const activeBuilding = startBuildingAudio(ctx, {
      volume: Number(vol.value),
      seed: Number(stingSeed.value) || 0,
      active: bldActive.checked,
      initialParams: readBuildingSliders(),
      onCue: (cue) => {
        lastBuildingCue = cue;
      },
    });
    building = activeBuilding;
    void activeBuilding.ready.catch(() => {
      if (building === activeBuilding) {
        building = null;
        activeBuilding.stop();
      }
    });
  }

  if (!transit && ctx) {
    const activeTransit = startTransitAudio(ctx, {
      volume: Number(vol.value),
      seed: Number(stingSeed.value) || 0,
      active: trnActive.checked,
      initialParams: readTransitSliders(),
      onCue: (cue) => {
        lastTransitCue = cue;
      },
    });
    transit = activeTransit;
    void activeTransit.ready.catch(() => {
      if (transit === activeTransit) {
        transit = null;
        activeTransit.stop();
      }
    });
  }

  if (!survival && ctx) {
    const activeSurvival = startSurvivalAudio(ctx, {
      volume: Number(vol.value),
      seed: Number(stingSeed.value) || 0,
      active: srvActive.checked,
      initialParams: readSurvivalSliders(),
      onCue: (cue) => {
        lastSurvivalCue = cue;
      },
    });
    survival = activeSurvival;
    void activeSurvival.ready.catch(() => {
      if (survival === activeSurvival) {
        survival = null;
        activeSurvival.stop();
      }
    });
  }

  if (!systemSpace) {
    systemSpace = createSystemSpaceAudioController(ctx, {
      volume: Number(vol.value),
      seed: Number(stingSeed.value) || 0,
      onCue: (cue) => {
        lastSystemSpaceCue = cue;
      },
    });
  }
  systemSpace.unlock();
  systemSpace.update(readSystemSpaceSliders(), performance.now());

  if (!craft) {
    craft = createCraftAudioController(ctx, { volume: Number(vol.value) });
  }
  craft.unlock();
  craft.update(readCraftSliders());

  if (!chimes && ctx) {
    const activeChimes = startChimeAudio(ctx, {
      volume: Number(vol.value),
      initialParams: readChimeSliders(),
    });
    chimes = activeChimes;
    void activeChimes.ready.catch(() => {
      if (chimes === activeChimes) {
        chimes = null;
        activeChimes.stop();
      }
    });
  }

  if (!echoStones) {
    echoStones = createEchoStonePlayer(ctx, { volume: Number(vol.value) });
  }
  echoStones.updateSpatial(readEchoSpatialSliders());
}

function triggerFaunaCall(kind: FaunaCallKind, pan: number): void {
  ensureStandaloneControllers();
  fauna?.triggerCall(kind, pan, 0.9);
  renderStatsSnapshot(`fauna:${kind}`);
}

$<HTMLButtonElement>('fauna-bird').onclick = () => triggerFaunaCall('bird', -0.45);
$<HTMLButtonElement>('fauna-glider').onclick = () => triggerFaunaCall('glider', 0.45);
$<HTMLButtonElement>('fauna-herd').onclick = () => triggerFaunaCall('herd', 0);
$<HTMLButtonElement>('fauna-chorus-preset').onclick = () => {
  faunaDensity.value = '0.85';
  faunaBirds.value = '0.8';
  faunaInsects.value = '0.65';
  faunaGliders.value = '0.45';
  faunaHerds.value = '0.5';
  faunaDawn.value = '0.9';
  dens.value = '1';
  daylight.value = '0.4';
  ensureStandaloneControllers();
  write();
  renderStatsSnapshot('fauna:dawn-chorus');
};

$<HTMLButtonElement>('bld-place').onclick = () => {
  bldActive.checked = true;
  ensureStandaloneControllers();
  const kind = bldPart.value as BuildingPartAudioKind;
  const enclosed = Number(bldEnclosure.value) >= 0.5;
  building?.setActive(true);
  building?.triggerPlacement(kind, 0.15, enclosed, 0.9);
  renderStatsSnapshot(`building:place:${kind}`);
};
$<HTMLButtonElement>('bld-remove').onclick = () => {
  bldActive.checked = true;
  ensureStandaloneControllers();
  const kind = bldPart.value as BuildingPartAudioKind;
  building?.setActive(true);
  building?.triggerRemoval(kind, -0.15, 0.85);
  renderStatsSnapshot(`building:remove:${kind}`);
};
$<HTMLButtonElement>('bld-sanctuary').onclick = () => {
  bldActive.checked = true;
  bldPart.value = 'shelter-beacon';
  bldEnclosure.value = '1';
  bldBeacon.value = '0.85';
  bldWind.value = '0.65';
  ensureStandaloneControllers();
  write();
  renderStatsSnapshot('building:sanctuary');
};

function triggerSystemSpaceEvent(kind: SystemSpaceAudioEventKind, pan: number): void {
  sysActive.checked = true;
  ensureStandaloneControllers();
  systemSpace?.triggerEvent(kind, pan, 0.95, performance.now());
  renderStatsSnapshot(`system-space:${kind}`);
}

function triggerTransitCue(kind: TransitAudioCueKind, pan = Number(trnPan.value)): void {
  trnActive.checked = true;
  ensureStandaloneControllers();
  const stationKind = trnStation.value as TransitStationAudioKind;
  transit?.setActive(true);
  transit?.setParams(readTransitSliders());
  transit?.triggerCue(kind, pan, 0.9, stationKind);
  renderStatsSnapshot(`transit:${kind}`);
}

$<HTMLButtonElement>('trn-depart').onclick = () => {
  trnRiding.checked = true;
  trnSpeed.value = '0.55';
  triggerTransitCue('departure-chime');
};
$<HTMLButtonElement>('trn-arrive').onclick = () => {
  trnRiding.checked = false;
  trnSpeed.value = '0.15';
  triggerTransitCue('arrival-chime');
};
$<HTMLButtonElement>('trn-tunnel-cue').onclick = () => {
  trnRiding.checked = true;
  trnStation.value = 'undercroft-vault';
  trnTunnel.value = '0.85';
  trnViaduct.value = '0.05';
  triggerTransitCue('tunnel-entry');
};
$<HTMLButtonElement>('trn-express').onclick = () => {
  trnActive.checked = true;
  trnRiding.checked = true;
  trnStation.value = 'rim-wall-terminal';
  trnSpeed.value = '0.95';
  trnRim.value = '0.90';
  trnViaduct.value = '0.75';
  trnTunnel.value = '0.15';
  trnPan.value = '0.45';
  ensureStandaloneControllers();
  write();
  transit?.triggerCue('rim-express', 0.45, 0.9, 'rim-wall-terminal');
  renderStatsSnapshot('transit:rim-express');
};
$<HTMLButtonElement>('trn-beacon').onclick = () => triggerTransitCue('station-beacon');

function triggerSurvivalCue(kind: SurvivalCueKind, pan = 0): void {
  srvActive.checked = true;
  ensureStandaloneControllers();
  survival?.setActive(true);
  survival?.setParams(readSurvivalSliders());
  survival?.triggerCue(kind, pan, 0.9);
  renderStatsSnapshot(`survival:${kind}`);
}

$<HTMLButtonElement>('srv-visor').onclick = () => {
  srvPressurized.checked = true;
  triggerSurvivalCue('visor-seal', 0);
};
$<HTMLButtonElement>('srv-pressurize').onclick = () => {
  srvPressurized.checked = true;
  triggerSurvivalCue('pressurize', 0);
};
$<HTMLButtonElement>('srv-depressurize').onclick = () => {
  srvPressurized.checked = false;
  triggerSurvivalCue('depressurize', 0);
};
$<HTMLButtonElement>('srv-warmth-cue').onclick = () => {
  srvShelter.value = '0.9';
  srvWarmth.value = '0.85';
  triggerSurvivalCue('shelter-warmth', 0.15);
};
$<HTMLButtonElement>('srv-recover').onclick = () => {
  srvExertion.value = '0.15';
  srvOxygen.value = '0.95';
  triggerSurvivalCue('stamina-recover', 0);
};
$<HTMLButtonElement>('srv-hypo').onclick = () => {
  srvWarmth.value = '0.1';
  srvShelter.value = '0';
  triggerSurvivalCue('hypothermia-chime', -0.2);
};
$<HTMLButtonElement>('srv-cold-vac').onclick = () => {
  srvActive.checked = true;
  srvPressurized.checked = true;
  dens.value = '0';
  srvShelter.value = '0';
  srvWarmth.value = '0.15';
  srvExertion.value = '0.85';
  srvOxygen.value = '0.35';
  ensureStandaloneControllers();
  write();
  survival?.triggerCue('hypothermia-chime', 0, 0.85);
  renderStatsSnapshot('survival:cold-vacuum');
};
$<HTMLButtonElement>('srv-warm-shelter').onclick = () => {
  srvActive.checked = true;
  srvPressurized.checked = false;
  dens.value = '1.2';
  srvShelter.value = '1';
  srvWarmth.value = '0.92';
  srvExertion.value = '0.05';
  srvOxygen.value = '1';
  ensureStandaloneControllers();
  write();
  survival?.triggerCue('shelter-warmth', 0, 0.85);
  renderStatsSnapshot('survival:warm-sanctuary');
};

$<HTMLButtonElement>('sys-rim-launch').onclick = () => {
  sysPhase.value = 'launching';
  sysPressurized.checked = true;
  sysLaunch.value = '0.85';
  sysSpeed.value = '0.65';
  triggerSystemSpaceEvent('rim-launch', -0.25);
};
$<HTMLButtonElement>('sys-plasma-entry').onclick = () => {
  sysPhase.value = 'returning';
  sysPressurized.checked = true;
  dens.value = '0.4';
  sysPlasma.value = '0.9';
  triggerSystemSpaceEvent('plasma-entry', 0);
};
$<HTMLButtonElement>('sys-gate-jump').onclick = () => {
  sysPhase.value = 'orbital';
  sysPressurized.checked = true;
  triggerSystemSpaceEvent('gate-jump', 0);
};
$<HTMLButtonElement>('sys-dock-seal').onclick = () => {
  sysPhase.value = 'on-ring';
  sysPressurized.checked = true;
  triggerSystemSpaceEvent('dock-seal', 0.25);
};
$<HTMLButtonElement>('sys-vacuum').onclick = () => {
  sysActive.checked = true;
  sysPhase.value = 'orbital';
  sysPressurized.checked = false;
  dens.value = '0';
  sysLaunch.value = '0';
  sysPlasma.value = '0';
  ensureStandaloneControllers();
  write();
  renderStatsSnapshot('system-space:vacuum-eva');
};

$<HTMLButtonElement>('crf-flycycle-skim').onclick = () => {
  crfTier.value = 'flycycle';
  crfBoost.checked = false;
  crfWater.checked = true;
  crfSpeed.value = '55';
  crfAlt.value = '2';
  crfEnergy.value = '0.9';
  crfRoll.value = '0.2';
  ensureStandaloneControllers();
  write();
  renderStatsSnapshot('craft:flycycle-skim');
};
$<HTMLButtonElement>('crf-ship-boost').onclick = () => {
  crfTier.value = 'ship';
  crfBoost.checked = true;
  crfWater.checked = false;
  crfSpeed.value = '680';
  crfAlt.value = '180';
  crfEnergy.value = '0.75';
  crfRoll.value = '-0.15';
  ensureStandaloneControllers();
  write();
  renderStatsSnapshot('craft:ship-boost');
};

$<HTMLButtonElement>('chm-gust-burst').onclick = () => {
  chmActive.checked = true;
  chmScale.value = 'lydian';
  chmMaterial.value = 'glass';
  chmWind.value = '0.8';
  chmGust.value = '0.95';
  chmPan.value = '-0.3';
  chmGain.value = '0.9';
  ensureStandaloneControllers();
  write();
  renderStatsSnapshot('chimes:glass-gust');
};

$<HTMLButtonElement>('ech-play').onclick = () => {
  ensureStandaloneControllers();
  echoStones?.play({
    timbre: echTimbre.value as EchoTimbre,
    cadence: echCadence.value as EchoCadence,
    seed: Number(stingSeed.value) || 42,
    patina: Number(echPatina.value),
    distanceM: Number(echDist.value),
    pan: Number(echPan.value),
    airDensity: Number(dens.value),
    mono: mono.checked,
  });
  renderStatsSnapshot(`echo-stones:play:${echTimbre.value}:${echCadence.value}`);
};
$<HTMLButtonElement>('ech-preview').onclick = () => {
  ensureStandaloneControllers();
  echoStones?.preview(
    echTimbre.value as EchoTimbre,
    echCadence.value as EchoCadence,
    Number(stingSeed.value) || 42,
    Number(echPatina.value),
  );
  renderStatsSnapshot(`echo-stones:preview:${echTimbre.value}:${echCadence.value}`);
};
$<HTMLButtonElement>('ech-duck').onclick = () => {
  ensureStandaloneControllers();
  write();
  renderStatsSnapshot('echo-stones:spatial-hum');
};
$<HTMLButtonElement>('ech-stop').onclick = () => {
  echoStones?.stop();
  renderStatsSnapshot('echo-stones:stop');
};

const musStar = $<HTMLSelectElement>('mus-star');
const musGain = $<HTMLInputElement>('mus-gain');
const musGainOut = $<HTMLOutputElement>('mus-gain-out');
const musEclipse = $<HTMLInputElement>('mus-eclipse');
const musEclipseOut = $<HTMLOutputElement>('mus-eclipse-out');
const musWind = $<HTMLInputElement>('mus-wind');
const musWindOut = $<HTMLOutputElement>('mus-wind-out');
let ringMusic: AmbientMusicController | null = null;

function syncRingMusic(): void {
  musGainOut.textContent = Number(musGain.value).toFixed(2);
  musEclipseOut.textContent = Number(musEclipse.value).toFixed(2);
  musWindOut.textContent = Number(musWind.value).toFixed(2);
  if (!ringMusic) return;
  ringMusic.setRing({ seed: Number(stingSeed.value) || 42, starClass: musStar.value });
  ringMusic.setParams({
    gain: Number(musGain.value),
    daylight: Number(daylight.value),
    eclipse: Number(musEclipse.value),
    windIntensity: Number(musWind.value),
    mono: mono.checked,
  });
}

function triggerMusicBloom(kind: MusicBloomKind): void {
  ensureStandaloneControllers();
  if (!ringMusic) {
    ringMusic = createAmbientMusicController(ctx, {
      ring: { seed: Number(stingSeed.value) || 42, starClass: musStar.value },
      bloomCooldownMs: 0,
    });
  }
  ringMusic.unlock();
  syncRingMusic();
  ringMusic.triggerBloom(kind);
  renderStatsSnapshot(`music:${kind}:${ringMusic.profile.modeName}`);
}

musStar.onchange = syncRingMusic;
musGain.oninput = syncRingMusic;
musEclipse.oninput = syncRingMusic;
musWind.oninput = syncRingMusic;
$<HTMLButtonElement>('mus-dawn').onclick = () => triggerMusicBloom('dawn');
$<HTMLButtonElement>('mus-overlook').onclick = () => triggerMusicBloom('overlook');
$<HTMLButtonElement>('mus-arch').onclick = () => triggerMusicBloom('arch-rise');
$<HTMLButtonElement>('mus-eclipse-btn').onclick = () => triggerMusicBloom('eclipse');
$<HTMLButtonElement>('mus-horizon').onclick = () => triggerMusicBloom('horizon');
