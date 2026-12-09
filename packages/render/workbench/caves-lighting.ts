// Interactive workbench for CavesLightingPass (?flags=caves-lighting, #1312, #1480).
import type { Quality } from '@arcward/core';
import createCavesLightingPass, { type CavesLightingPass } from '../src/caves-lighting/pass.ts';
import {
  CAVES_LIGHTING_FLAG,
  type CavePointLightInput,
  type CaveShaftInput,
} from '../src/caves-lighting/types.ts';
import { skyPresetById } from '../src/sky/presets.ts';
import { createCaveHallPass, startWorkbenchHost } from './_shared.ts';

const scenarioSel = document.getElementById('sel-scenario') as HTMLSelectElement;
const torchesSel = document.getElementById('sel-torches') as HTMLSelectElement;
const focusSel = document.getElementById('sel-focus') as HTMLSelectElement;
const timeSel = document.getElementById('sel-time') as HTMLSelectElement;
const lampBtn = document.getElementById('btn-lamp') as HTMLButtonElement;
const qualityBtn = document.getElementById('btn-quality') as HTMLButtonElement;

const ring = skyPresetById('tuned').spec;
const caveCenter = { absS: 64, u: 0, h: -20 } as const;
const hallPass = createCaveHallPass(caveCenter);
const cavesLightingPass = createCavesLightingPass() as CavesLightingPass;

let quality: Quality =
  new URLSearchParams(location.search).get('quality') === 'high' ? 'high' : 'low';
let headlampOn = true;
let headlampFocus = Number(focusSel.value) || 0.55;
let currentSurfaceH = 12;
let currentEnclosure = 0.92;

const ALL_TORCHES: readonly CavePointLightInput[] = [
  {
    absS: 64,
    u: -7.5,
    h: -20.5,
    radiusM: 22,
    colorRgb: [1.0, 0.56, 0.22],
    intensity: 2.2,
    phaseRad: 0.4,
  },
  {
    absS: 68,
    u: 7.5,
    h: -20.0,
    radiusM: 22,
    colorRgb: [1.0, 0.62, 0.28],
    intensity: 2.1,
    phaseRad: 1.9,
  },
  {
    absS: 80,
    u: -5.5,
    h: -19.5,
    radiusM: 24,
    colorRgb: [0.28, 0.85, 0.95],
    intensity: 1.8,
    phaseRad: 3.1,
  },
  {
    absS: 82,
    u: 6.0,
    h: -18.5,
    radiusM: 26,
    colorRgb: [0.95, 0.42, 0.82],
    intensity: 1.6,
    phaseRad: 4.5,
  },
];

const SHAFTS_BY_SCENARIO: Record<string, readonly CaveShaftInput[]> = {
  sinkhole: [
    { kind: 'sinkhole', absS: 74, u: 0, surfaceH: 12, floorH: -24, radiusM: 6.5, intensity: 1.15 },
    { kind: 'mouth', absS: 40, u: -10, surfaceH: 10, floorH: -22, radiusM: 5.0, intensity: 0.85 },
  ],
  starwell: [
    { kind: 'starwell', absS: 74, u: 0, surfaceH: 48, floorH: -24, radiusM: 7.0, intensity: 1.35 },
  ],
  dark: [],
  surface: [],
};

const host = await startWorkbenchHost({
  id: 'caves-lighting',
  ring,
  enableTerrain: false,
  enableAtmosphere: false,
  initialCamera: {
    s: 46,
    u: 0,
    h: -19,
    yaw: 0,
    pitch: 0.04,
    fovRad: 1.1,
  },
  initialTimeFrac: 0.5,
  flags: [CAVES_LIGHTING_FLAG],
  extraPasses: [
    { id: 'workbench-cave-hall', module: { default: () => hallPass } },
    {
      id: 'caves-lighting',
      module: { default: () => cavesLightingPass, flag: CAVES_LIGHTING_FLAG },
    },
  ],
  formatExtraStats: ({ camera }) =>
    `active=${String(cavesLightingPass.lastActive)} · shafts=${cavesLightingPass.lastActiveShafts} · pts=${cavesLightingPass.lastActivePointLights} · depth=${Math.max(0, currentSurfaceH - camera.h).toFixed(1)}m · enc=${currentEnclosure.toFixed(2)}`,
});

function syncCaveState(): void {
  const scenario = scenarioSel.value;
  if (scenario === 'surface') {
    currentSurfaceH = 12;
    currentEnclosure = 0;
    host.camera.s = 46;
    host.camera.u = 0;
    host.camera.h = 22;
    host.camera.pitch = -0.1;
  } else {
    currentSurfaceH = scenario === 'starwell' ? 48 : 12;
    currentEnclosure = scenario === 'dark' ? 1.0 : 0.92;
    if (host.camera.h > -8) {
      host.camera.s = 46;
      host.camera.u = 0;
      host.camera.h = -19;
      host.camera.pitch = 0.04;
    }
  }
  cavesLightingPass.setCaveContext(currentSurfaceH, currentEnclosure);
  cavesLightingPass.setShafts(SHAFTS_BY_SCENARIO[scenario] ?? []);
  const torchCount = Math.max(0, Math.min(4, Number(torchesSel.value) || 0));
  cavesLightingPass.setPointLights(ALL_TORCHES.slice(0, torchCount));
  cavesLightingPass.setSuitHeadlamp({
    enabled: headlampOn,
    focus: headlampFocus,
    radiusM: 28,
    intensity: 1.45,
  });
}

syncCaveState();
qualityBtn.textContent = `Quality: ${quality}`;
lampBtn.textContent = `Headlamp: ${headlampOn ? 'on' : 'off'}`;

scenarioSel.addEventListener('change', syncCaveState);
torchesSel.addEventListener('change', syncCaveState);
focusSel.addEventListener('change', () => {
  headlampFocus = Number(focusSel.value) || 0.55;
  syncCaveState();
});
timeSel.addEventListener('change', () => {
  host.handle.setTimeFrac(Number(timeSel.value));
});
lampBtn.addEventListener('click', () => {
  headlampOn = !headlampOn;
  lampBtn.textContent = `Headlamp: ${headlampOn ? 'on' : 'off'}`;
  syncCaveState();
});
qualityBtn.addEventListener('click', () => {
  quality = quality === 'low' ? 'high' : 'low';
  qualityBtn.textContent = `Quality: ${quality}`;
  host.handle.setQuality(quality);
});
