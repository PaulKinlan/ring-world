// Close-up fauna visual inspection turntable workbench (`workbench/fauna.html`, #5227).
// Renders all 5 body plans (`grazer`, `glider`, `shoaler`, `burrower`, `construct`) on a flat
// `h = 0` metric turntable stage with orbit, zoom, sun/twilight angle, gait speed, and LOD0/1/2
// selector, plus deterministic URL query presets for repeatable Metal 3 close-up captures.
import type { RingSpec } from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { buildFaunaBatchFromItems, generateProceduralFaunaBatch } from '../src/fauna/batch.ts';
import createFaunaPass, { type FaunaPass, flag as faunaFlag } from '../src/fauna/pass.ts';
import { FAUNA_BODY_PLANS, type FaunaBodyPlan, type FaunaRenderItem } from '../src/fauna/types.ts';
import { captureFrame } from '../src/frame/testing.ts';
import { skyPresetById } from '../src/sky/presets.ts';
import { startWorkbenchHost } from './_shared.ts';
import { createTurntableStagePass } from './fauna-stage.ts';

import {
  meshStatus,
  parseSpecimen,
  type Specimen,
  specimenBatch,
  specimenQuery,
  specimens,
} from './species-turntable.ts';

export type FaunaWorkbenchPlan = FaunaBodyPlan | 'all' | 'herd';
export type FaunaWorkbenchLod = 'auto' | '0' | '1' | '2';

export interface FaunaWorkbenchControls {
  readonly catalog: HTMLOptGroupElement;
  readonly meshSel: HTMLSelectElement;
  readonly info: HTMLOutputElement;
  readonly planSel: HTMLSelectElement;
  readonly angleSel: HTMLSelectElement;
  readonly lightSel: HTMLSelectElement;
  readonly lodSel: HTMLSelectElement;
  readonly orbitEl: HTMLInputElement;
  readonly orbitOut: HTMLOutputElement;
  readonly distEl: HTMLInputElement;
  readonly distOut: HTMLOutputElement;
  readonly timeEl: HTMLInputElement;
  readonly timeOut: HTMLOutputElement;
  readonly gaitEl: HTMLInputElement;
  readonly gaitOut: HTMLOutputElement;
  readonly spinEl: HTMLInputElement;
}

export interface FaunaWorkbenchHandle {
  readonly ready: boolean;
  setPlan: (plan: FaunaWorkbenchPlan) => void;
  setOrbitDeg: (deg: number) => void;
  setElevDeg: (deg: number) => void;
  setDistM: (distM: number) => void;
  setTimeFrac: (t: number) => void;
  setGait: (speedScale: number) => void;
  setLod: (lod: FaunaWorkbenchLod) => void;
  setSpin: (enabled: boolean) => void;
  captureFrame: () => Promise<{ width: number; height: number; rgba: Uint8Array }>;
  stats: () => Record<string, unknown>;
  destroy: () => void;
}

interface PlanShowcaseSpec {
  readonly lengthM: number;
  readonly shoulderHeightM: number;
  readonly stageH: number;
  readonly targetH: number;
  readonly closeDistM: number;
  readonly baseSpeedMps: number;
  readonly lineupU: number;
}

const PLAN_SHOWCASE: Record<FaunaBodyPlan, PlanShowcaseSpec> = {
  grazer: {
    lengthM: 2.2,
    shoulderHeightM: 1.55,
    stageH: 0.0,
    targetH: 0.92,
    closeDistM: 3.4,
    baseSpeedMps: 2.4,
    lineupU: -5.6,
  },
  glider: {
    lengthM: 2.4,
    shoulderHeightM: 0.72,
    stageH: 1.35,
    targetH: 1.35,
    closeDistM: 3.8,
    baseSpeedMps: 9.0,
    lineupU: -2.8,
  },
  shoaler: {
    lengthM: 1.9,
    shoulderHeightM: 0.65,
    stageH: 0.95,
    targetH: 0.95,
    closeDistM: 3.1,
    baseSpeedMps: 4.5,
    lineupU: 0.0,
  },
  burrower: {
    lengthM: 1.75,
    shoulderHeightM: 0.78,
    stageH: 0.0,
    targetH: 0.44,
    closeDistM: 2.7,
    baseSpeedMps: 2.1,
    lineupU: 2.8,
  },
  construct: {
    lengthM: 2.0,
    shoulderHeightM: 1.45,
    stageH: 0.45,
    targetH: 1.15,
    closeDistM: 3.3,
    baseSpeedMps: 2.6,
    lineupU: 5.6,
  },
};

const ANGLE_PRESETS: Record<string, { readonly orbitDeg: number; readonly elevDeg: number }> = {
  front: { orbitDeg: 0, elevDeg: 10 },
  front34: { orbitDeg: 35, elevDeg: 16 },
  side: { orbitDeg: 90, elevDeg: 10 },
  rear34: { orbitDeg: 145, elevDeg: 18 },
  top: { orbitDeg: 35, elevDeg: 55 },
};

const LIGHT_PRESETS: Record<string, number> = {
  noon: 0.48,
  morning: 0.36,
  golden: 0.29,
  twilight: 0.24,
};

const LOD_PROBE_DIST_M: Record<'0' | '1' | '2', number> = {
  '0': 12,
  '1': 55,
  '2': 110,
};

function parsePlan(raw: string | null): FaunaWorkbenchPlan {
  if (raw === 'all' || raw === 'herd') return raw;
  if (raw && (FAUNA_BODY_PLANS as readonly string[]).includes(raw)) {
    return raw as FaunaBodyPlan;
  }
  return 'all';
}

function parseLod(raw: string | null): FaunaWorkbenchLod {
  return raw === '0' || raw === '1' || raw === '2' ? raw : 'auto';
}

function buildShowcaseItems(plan: FaunaBodyPlan | 'all', gaitScale: number): FaunaRenderItem[] {
  const plans: readonly FaunaBodyPlan[] = plan === 'all' ? FAUNA_BODY_PLANS : [plan];
  const items: FaunaRenderItem[] = [];
  for (let i = 0; i < plans.length; i++) {
    const bodyPlan = plans[i] as FaunaBodyPlan;
    const spec = PLAN_SHOWCASE[bodyPlan];
    items.push({
      ts0: 0,
      s: 0,
      u: plan === 'all' ? spec.lineupU : 0,
      h: spec.stageH,
      yawRad: plan === 'all' ? 0.42 : 0,
      pitchRad: 0,
      speedMps: spec.baseSpeedMps * gaitScale,
      phaseOffset: i * 1.15,
      bodyPlan,
      bodyLengthM: spec.lengthM,
      shoulderHeightM: spec.shoulderHeightM,
    });
  }
  return items;
}

export async function mountFaunaWorkbench(
  controls: FaunaWorkbenchControls,
  querySearch = location.search,
): Promise<FaunaWorkbenchHandle> {
  const params = new URLSearchParams(querySearch);
  const ring: RingSpec = skyPresetById('tuned').spec;
  const rk = computeRingKey(ring);
  const faunaPass = createFaunaPass() as FaunaPass & {
    setLodOverride?: (lod: 0 | 1 | 2 | null) => void;
  };
  const stagePass = createTurntableStagePass();

  let specimen = parseSpecimen(params);
  let activePlan: FaunaWorkbenchPlan = specimen?.spec.bodyPlan ?? parsePlan(params.get('plan'));
  let invalid = !specimen && (params.has('species') || params.has('ring'));
  for (const animal of specimens) {
    controls.catalog.append(
      new Option(
        `${animal.name} · ${animal.ring} #${animal.spec.id}`,
        `${animal.key}/${animal.spec.id}`,
      ),
    );
  }
  const mode = params.get('mesh');
  controls.meshSel.value = mode === 'missing' || mode === 'disabled' ? mode : 'auto';
  controls.angleSel.value = Object.hasOwn(ANGLE_PRESETS, params.get('angle') ?? '')
    ? String(params.get('angle'))
    : 'front34';
  const anglePreset = ANGLE_PRESETS[controls.angleSel.value];
  let orbitDeg =
    params.has('orbit') && Number.isFinite(Number(params.get('orbit')))
      ? Number(params.get('orbit'))
      : (anglePreset?.orbitDeg ?? 35);
  let elevDeg =
    params.has('elev') && Number.isFinite(Number(params.get('elev')))
      ? Number(params.get('elev'))
      : (anglePreset?.elevDeg ?? 16);
  const defaultDistFor = (p: FaunaWorkbenchPlan): number =>
    specimen
      ? Math.max(1.5, specimen.spec.bodyLengthM * 1.85)
      : p === 'all'
        ? 12.6
        : p === 'herd'
          ? 18.0
          : PLAN_SHOWCASE[p].closeDistM;
  let distM =
    params.has('dist') && Number.isFinite(Number(params.get('dist')))
      ? Math.max(1.2, Math.min(25, Number(params.get('dist'))))
      : defaultDistFor(activePlan);
  const lightParam = params.get('light');
  const initialTimeFrac =
    params.has('t') && Number.isFinite(Number(params.get('t')))
      ? Number(params.get('t'))
      : ((lightParam && Object.hasOwn(LIGHT_PRESETS, lightParam)
          ? LIGHT_PRESETS[lightParam]
          : 0.42) ?? 0.42);
  let gaitScale =
    params.has('gait') && Number.isFinite(Number(params.get('gait')))
      ? Math.max(0, Math.min(2.5, Number(params.get('gait'))))
      : 1.0;
  let activeLod: FaunaWorkbenchLod = parseLod(params.get('lod'));
  let spinEnabled =
    params.get('spin') === '1' || (!params.has('spin') && params.get('hud') !== '0');

  const BASE_FOV_RAD = 0.88;

  const syncBatch = (): void => {
    faunaPass.setReducedMotion(gaitScale <= 0.001);
    controls.meshSel.disabled = !specimen;
    faunaPass.setModularFaunaEnabled(!specimen || controls.meshSel.value !== 'disabled');
    if (specimen) {
      faunaPass.setFaunaBatch(
        specimenBatch(specimen, gaitScale, controls.meshSel.value === 'missing'),
      );
    } else if (activePlan === 'herd') {
      const batch = generateProceduralFaunaBatch(ring, rk, { ts0: 0, s: 0, u: 0, h: 0 }, 128, 28);
      for (let i = 0; i < batch.count; i++) {
        const sp = batch.species[batch.speciesId[i] ?? 0];
        batch.h[i] =
          sp?.bodyPlan === 'glider'
            ? 3.0 + (i % 5) * 1.2
            : sp?.bodyPlan === 'shoaler'
              ? 1.0 + (i % 3) * 0.4
              : sp?.bodyPlan === 'construct'
                ? 0.6
                : 0.0;
        if (batch.speedMps) batch.speedMps[i] = (batch.speedMps[i] ?? 0) * gaitScale;
      }
      faunaPass.setFaunaBatch(batch);
    } else {
      faunaPass.setFaunaBatch(
        buildFaunaBatchFromItems(rk, buildShowcaseItems(activePlan, gaitScale)),
      );
    }
    if (typeof faunaPass.setLodOverride === 'function') {
      faunaPass.setLodOverride(activeLod === 'auto' ? null : (Number(activeLod) as 0 | 1 | 2));
    }
  };

  const applyCamera = (cam: {
    s: number;
    u: number;
    h: number;
    yaw: number;
    pitch: number;
    fovRad: number;
  }): void => {
    const targetH = specimen
      ? specimen.spec.shoulderHeightM * 0.63
      : activePlan === 'all' || activePlan === 'herd'
        ? 0.95
        : PLAN_SHOWCASE[activePlan].targetH;
    const hasNativeLod = typeof faunaPass.setLodOverride === 'function';
    // When inspecting LOD0/1/2 on a distance-driven FaunaPass, pull the camera to the target LOD
    // band while tightening FOV proportionally so the creature stays the same size on screen.
    const effectiveDist =
      !hasNativeLod && activeLod !== 'auto' ? Math.max(distM, LOD_PROBE_DIST_M[activeLod]) : distM;
    const fovRad =
      effectiveDist > distM
        ? 2 * Math.atan((Math.tan(BASE_FOV_RAD / 2) * distM) / effectiveDist)
        : BASE_FOV_RAD;
    const az = (orbitDeg * Math.PI) / 180;
    const el = (Math.max(2, Math.min(75, elevDeg)) * Math.PI) / 180;
    const horiz = effectiveDist * Math.cos(el);
    cam.s = horiz * Math.cos(az);
    cam.u = horiz * Math.sin(az);
    cam.h = targetH + effectiveDist * Math.sin(el);
    cam.yaw = Math.atan2(-cam.u, -cam.s);
    cam.pitch = Math.atan2(targetH - cam.h, Math.max(1e-4, horiz));
    cam.fovRad = fovRad;
  };

  const initialCamera = { s: 4, u: 2, h: 1.8, yaw: Math.PI, pitch: -0.2, fovRad: BASE_FOV_RAD };
  applyCamera(initialCamera);
  syncBatch();

  // A single catalog animal is always inside the first automatic LOD band
  // (zoom is capped at 25 m, LOD 1 begins at 35 m).
  const status = () => meshStatus(faunaPass.getFaunaBatch(), faunaPass.modularAtlasStats);
  const refreshInfo = () => {
    const animal = specimen;
    const text = animal
      ? [
          status(),
          `LOD ${activeLod === 'auto' ? '0 (auto)' : activeLod}`,
          `seed ${animal.seed}`,
          `genome ${faunaPass.getFaunaBatch()?.species[0]?.morphology?.genomeHash ?? 'omitted'}`,
        ].join('  /  ')
      : invalid
        ? 'Unknown specimen. Showing the selected showcase instead.'
        : 'Showcase · legacy body plans';
    if (controls.info.value !== text) controls.info.value = text;
  };
  const host = await startWorkbenchHost({
    id: 'fauna',
    ring,
    initialCamera,
    initialTimeFrac,
    enableTerrain: false,
    enableAtmosphere: true,
    flags: [faunaFlag],
    extraPasses: [
      { id: 'fauna-turntable-stage', module: { default: () => stagePass } },
      { id: 'fauna', module: { default: () => faunaPass, flag: faunaFlag } },
    ],
    onTick({ dtS, camera }) {
      if (spinEnabled) {
        orbitDeg = (orbitDeg + dtS * 22) % 360;
        controls.orbitEl.value = String(Math.round(orbitDeg));
        controls.orbitOut.textContent = `${Math.round(orbitDeg)}°`;
      }
      applyCamera(camera);
    },
    formatExtraStats() {
      refreshInfo();
      const s = faunaPass.stats;
      return [
        `plan: ${activePlan}  lod: ${activeLod}  gait: ${gaitScale.toFixed(2)}x`,
        `orbit: ${Math.round(orbitDeg)}°  elev: ${Math.round(elevDeg)}°  dist: ${distM.toFixed(1)} m`,
        `fauna: visible=${s.lastVisibleCount} draws=${s.lastDrawCalls} coalesced=${s.lastCoalesced}`,
      ].join('\n');
    },
  });

  refreshInfo();
  const syncControlReadouts = (): void => {
    controls.planSel.value = specimen ? `${specimen.key}/${specimen.spec.id}` : activePlan;
    controls.lodSel.value = activeLod;
    controls.orbitEl.value = String(Math.round(((orbitDeg % 360) + 360) % 360));
    controls.orbitOut.textContent = `${Math.round(orbitDeg)}°`;
    controls.distEl.value = distM.toFixed(1);
    controls.distOut.textContent = `${distM.toFixed(1)} m`;
    controls.lightSel.value =
      Object.keys(LIGHT_PRESETS).find((name) => LIGHT_PRESETS[name] === initialTimeFrac) ??
      'custom';
    controls.timeEl.value = initialTimeFrac.toFixed(2);
    controls.timeOut.textContent = initialTimeFrac.toFixed(2);
    controls.gaitEl.value = gaitScale.toFixed(2);
    controls.gaitOut.textContent = `${gaitScale.toFixed(2)}x`;
    controls.spinEl.checked = spinEnabled;
  };
  syncControlReadouts();

  const setPlan = (plan: FaunaWorkbenchPlan, animal?: Specimen): void => {
    specimen = animal;
    invalid = false;
    activePlan = plan;
    distM = defaultDistFor(plan);
    controls.planSel.value = animal ? `${animal.key}/${animal.spec.id}` : plan;
    controls.distEl.value = distM.toFixed(1);
    controls.distOut.textContent = `${distM.toFixed(1)} m`;
    syncBatch();
    refreshInfo();
    applyCamera(host.camera);
  };
  const setOrbitDeg = (deg: number): void => {
    if (!Number.isFinite(deg)) return;
    orbitDeg = ((deg % 360) + 360) % 360;
    controls.orbitEl.value = String(Math.round(orbitDeg));
    controls.orbitOut.textContent = `${Math.round(orbitDeg)}°`;
    applyCamera(host.camera);
  };
  const setElevDeg = (deg: number): void => {
    if (!Number.isFinite(deg)) return;
    elevDeg = Math.max(2, Math.min(75, deg));
    applyCamera(host.camera);
  };
  const setDistM = (d: number): void => {
    if (!Number.isFinite(d)) return;
    distM = Math.max(1.2, Math.min(25, d));
    controls.distEl.value = distM.toFixed(1);
    controls.distOut.textContent = `${distM.toFixed(1)} m`;
    applyCamera(host.camera);
  };
  const setTimeFrac = (t: number): void => {
    if (!Number.isFinite(t)) return;
    const clamped = Math.max(0, Math.min(1, t));
    host.handle.setTimeFrac(clamped);
    controls.lightSel.value =
      Object.keys(LIGHT_PRESETS).find((name) => LIGHT_PRESETS[name] === clamped) ?? 'custom';
    controls.timeEl.value = clamped.toFixed(2);
    controls.timeOut.textContent = clamped.toFixed(2);
  };
  const setGait = (speedScale: number): void => {
    if (!Number.isFinite(speedScale)) return;
    gaitScale = Math.max(0, Math.min(2.5, speedScale));
    controls.gaitEl.value = gaitScale.toFixed(2);
    controls.gaitOut.textContent = `${gaitScale.toFixed(2)}x`;
    syncBatch();
  };
  const setLod = (lod: FaunaWorkbenchLod): void => {
    activeLod = lod;
    controls.lodSel.value = lod;
    syncBatch();
    refreshInfo();
    applyCamera(host.camera);
  };
  const setSpin = (enabled: boolean): void => {
    spinEnabled = Boolean(enabled);
    controls.spinEl.checked = spinEnabled;
  };

  // Persist the full inspection pose so reviewers can share the address bar URL.
  const updateLink = () => {
    refreshInfo();
    const url = new URL(location.href);
    const q = url.searchParams;
    specimenQuery(q, specimen);
    q.set('plan', activePlan);
    q.set('mesh', controls.meshSel.value);
    q.set('angle', controls.angleSel.value);
    q.set('orbit', String(orbitDeg));
    q.set('elev', String(elevDeg));
    q.set('dist', String(distM));
    q.set('gait', String(gaitScale));
    q.set('lod', activeLod);
    q.set('spin', spinEnabled ? '1' : '0');
    q.set('t', controls.timeOut.textContent ?? String(initialTimeFrac));
    history.replaceState(history.state, '', url);
  };
  controls.planSel.addEventListener('change', () => {
    const value = controls.planSel.value;
    const selected = specimens.find((a) => `${a.key}/${a.spec.id}` === value);
    setPlan(selected?.spec.bodyPlan ?? parsePlan(value), selected);
  });
  controls.meshSel.addEventListener('change', syncBatch);
  controls.angleSel.addEventListener('change', () => {
    const preset = ANGLE_PRESETS[controls.angleSel.value];
    if (preset) {
      setSpin(false);
      setOrbitDeg(preset.orbitDeg);
      setElevDeg(preset.elevDeg);
    }
  });
  controls.lightSel.addEventListener('change', () => {
    const t = LIGHT_PRESETS[controls.lightSel.value];
    if (t !== undefined) setTimeFrac(t);
  });
  controls.lodSel.addEventListener('change', () => setLod(parseLod(controls.lodSel.value)));
  controls.orbitEl.addEventListener('input', () => {
    setSpin(false);
    setOrbitDeg(Number(controls.orbitEl.value));
  });
  controls.distEl.addEventListener('input', () => setDistM(Number(controls.distEl.value)));
  controls.timeEl.addEventListener('input', () => setTimeFrac(Number(controls.timeEl.value)));
  controls.gaitEl.addEventListener('input', () => setGait(Number(controls.gaitEl.value)));
  controls.spinEl.addEventListener('change', () => setSpin(controls.spinEl.checked));

  for (const el of [
    controls.planSel,
    controls.meshSel,
    controls.angleSel,
    controls.lightSel,
    controls.lodSel,
    controls.orbitEl,
    controls.distEl,
    controls.timeEl,
    controls.gaitEl,
    controls.spinEl,
  ]) {
    el.addEventListener('change', updateLink);
  }

  return {
    get ready() {
      return host.handle.ready;
    },
    setPlan,
    setOrbitDeg,
    setElevDeg,
    setDistM,
    setTimeFrac,
    setGait,
    setLod,
    setSpin,
    captureFrame: () => captureFrame(host.renderer),
    stats: () => ({
      ...host.handle.stats(),
      plan: activePlan,
      lod: activeLod,
      gait: gaitScale,
      orbitDeg,
      elevDeg,
      distM,
      fauna: { ...faunaPass.stats },
      specimen: specimen?.name,
      seed: specimen?.seed,
      speciesId: specimen?.spec.id,
      genomeHash: faunaPass.getFaunaBatch()?.species[0]?.morphology?.genomeHash,
      mesh: status(),
      atlas: faunaPass.modularAtlasStats,
    }),
    destroy: () => host.handle.destroy(),
  };
}
