// Zero-allocation per-frame instance & particle packer for SK4 Survey Drones (`#4870`).
import {
  MODEL_INSTANCE_FIELD,
  MODEL_INSTANCE_STRIDE,
  type Quality,
  type QualityPreset,
  type RingSpec,
  type SidekickId,
  type ViewState,
} from '@arcward/core';
import {
  clamp01,
  getSidekickTierBudget,
  hash01,
  isSidekickPosInOneillWindow,
  normZero,
  SIDEKICK_EFFECT_INSTANCE_FLOATS,
  SIDEKICK_EFFECT_KIND,
  SIDEKICK_HDR_CAP,
  SIDEKICK_MAX_DRONES,
  SIDEKICK_PULSE_HZ,
  type SidekickPackResult,
  type SidekickTrack,
  safeSidekickDeltaS,
  stepSidekickTracks,
} from './types.ts';

const TWO_PI = Math.PI * 2;

function writeModelInstance(
  out: Float32Array,
  idx: number,
  x: number,
  y: number,
  z: number,
  yaw: number,
  scale: number,
  modelIndex: number,
  tintSeed: number,
  fade: number,
): void {
  const o = idx * MODEL_INSTANCE_STRIDE;
  out[o + MODEL_INSTANCE_FIELD.x] = normZero(x);
  out[o + MODEL_INSTANCE_FIELD.y] = normZero(y);
  out[o + MODEL_INSTANCE_FIELD.z] = normZero(z);
  out[o + MODEL_INSTANCE_FIELD.yaw] = normZero(yaw);
  out[o + MODEL_INSTANCE_FIELD.scale] = normZero(scale);
  out[o + MODEL_INSTANCE_FIELD.modelIndex] = modelIndex;
  out[o + MODEL_INSTANCE_FIELD.tintSeed] = clamp01(tintSeed);
  out[o + MODEL_INSTANCE_FIELD.fade] = clamp01(fade);
}

function writeEffectInstance(
  out: Float32Array,
  idx: number,
  x: number,
  y: number,
  z: number,
  kind: number,
  ax: number,
  ay: number,
  az: number,
  sizeM: number,
  hueSeed: number,
  alpha: number,
  phase: number,
  seed: number,
): void {
  const o = idx * SIDEKICK_EFFECT_INSTANCE_FLOATS;
  out[o] = normZero(x);
  out[o + 1] = normZero(y);
  out[o + 2] = normZero(z);
  out[o + 3] = kind;
  out[o + 4] = normZero(ax);
  out[o + 5] = normZero(ay);
  out[o + 6] = normZero(az);
  out[o + 7] = sizeM;
  out[o + 8] = hueSeed;
  out[o + 9] = alpha;
  out[o + 10] = phase;
  out[o + 11] = seed;
}

const EMPTY_PACK: SidekickPackResult = {
  droneCount: 0,
  modelInstances: 0,
  effectInstances: 0,
  sparkCount: 0,
  dustCount: 0,
  badgeCount: 0,
};

/**
 * Packs active sidekick drones into `ModelPass` instances (`<= 3 * MAX_RENDER_SIDEKICKS`) and
 * GPU billboard effect instances (`<= SIDEKICK_EFFECT_MAX_INSTANCES`). Zero heap allocation.
 */
export function packSidekickFrameInto(
  modelOut: Float32Array,
  effectUniformsOut: Float32Array,
  effectStorageOut: Float32Array,
  tracks: Map<SidekickId, SidekickTrack>,
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState> | null | undefined,
  quality: Quality | QualityPreset,
  timeS: number,
  dtS: number,
  globalReducedMotion: boolean,
): SidekickPackResult {
  if (!ring || !view || tracks.size === 0) return EMPTY_PACK;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) return EMPTY_PACK;

  stepSidekickTracks(tracks, dtS, globalReducedMotion);

  const budget = getSidekickTierBudget(quality);
  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const modelCap = Math.floor(modelOut.length / MODEL_INSTANCE_STRIDE);
  const effectCap = Math.floor(effectStorageOut.length / SIDEKICK_EFFECT_INSTANCE_FLOATS);

  let droneCount = 0;
  let modelInstances = 0;
  let effectInstances = 0;
  let sparkCount = 0;
  let dustCount = 0;
  let badgeCount = 0;
  let anyReduced = globalReducedMotion;

  for (const track of tracks.values()) {
    if (droneCount >= SIDEKICK_MAX_DRONES) break;
    const s = track.state;
    if (isSidekickPosInOneillWindow(ring, s.pose.pos)) continue;

    const dx = safeSidekickDeltaS(view, s.pose.pos, circ);
    const dy = s.pose.pos.u - view.u;
    const dz = s.pose.pos.h - view.h;
    if (!Number.isFinite(dx + dy + dz)) continue;

    const dist = Math.hypot(dx, dy, dz);
    if (!(dist <= budget.maxDistM)) continue;
    const fade =
      dist <= budget.fadeStartM || budget.maxDistM <= budget.fadeStartM
        ? 1
        : clamp01(1 - (dist - budget.fadeStartM) / (budget.maxDistM - budget.fadeStartM));
    if (fade <= 0.01) continue;

    const reduced = globalReducedMotion || s.reducedMotion === true;
    if (reduced) anyReduced = true;

    const land = track.landBlend;
    const flightWeight = 1 - land;
    const hoverBob =
      reduced || flightWeight <= 0.001
        ? 0
        : Math.sin(safeTime * 2.4 + track.seed01 * TWO_PI) * 0.055 * flightWeight;
    const bounce =
      reduced || s.mode !== 'walk' || track.touchdownTimerS >= 0.45
        ? 0
        : -Math.sin(track.touchdownTimerS * Math.PI * 3.5) *
          Math.exp(-track.touchdownTimerS * 7.5) *
          0.075;
    const hullLiftM = 0.22 + 0.18 * flightWeight + hoverBob + bounce;
    const skidsOffsetM = hullLiftM - 0.14 * land;
    const skidsScale = 0.72 + 0.32 * land;
    const isWorking = track.workRamp > 0.02;
    const isDigging = track.lastActiveWork === 'dig' && isWorking;
    const isSurveying = track.lastActiveWork === 'survey' && isWorking;
    const gimbalDropM = hullLiftM - 0.13 * track.workRamp;

    droneCount++;

    if (modelInstances + 3 <= modelCap) {
      writeModelInstance(
        modelOut,
        modelInstances++,
        dx,
        dy,
        dz + hullLiftM,
        track.yawRad,
        1,
        0,
        track.seed01,
        fade,
      );
      writeModelInstance(
        modelOut,
        modelInstances++,
        dx,
        dy,
        dz + skidsOffsetM,
        track.yawRad,
        skidsScale,
        1,
        track.seed01,
        fade,
      );
      if (isWorking || land > 0.05) {
        writeModelInstance(
          modelOut,
          modelInstances++,
          dx,
          dy,
          dz + gimbalDropM,
          track.yawRad,
          0.85 + 0.15 * track.workRamp,
          2,
          track.seed01,
          fade,
        );
      }
    }

    if (effectInstances < effectCap) {
      const badgeBounce = reduced ? 0 : Math.sin(safeTime * 1.8 + track.seed01 * TWO_PI) * 0.035;
      writeEffectInstance(
        effectStorageOut,
        effectInstances++,
        dx,
        dy,
        dz + hullLiftM + 0.92 + badgeBounce,
        SIDEKICK_EFFECT_KIND.agentBadge,
        0,
        0,
        1,
        0.44,
        track.seed01,
        0.95 * fade,
        reduced ? 0 : (safeTime * SIDEKICK_PULSE_HZ + track.seed01) % 1,
        track.seed01,
      );
      badgeCount++;
    }

    if (effectInstances < effectCap) {
      const blocked = s.status === 'stuck' || s.status === 'blocked';
      const thrusterAlpha = blocked
        ? (0.55 +
            0.3 * (reduced ? 1 : Math.sin(safeTime * TWO_PI * SIDEKICK_PULSE_HZ) * 0.5 + 0.5)) *
          fade
        : (0.28 + 0.62 * flightWeight) * fade;
      const thrusterSize = 0.34 + 0.16 * flightWeight;
      writeEffectInstance(
        effectStorageOut,
        effectInstances++,
        dx,
        dy,
        dz + hullLiftM - 0.12,
        SIDEKICK_EFFECT_KIND.thruster,
        0,
        0,
        1,
        thrusterSize,
        blocked ? -1 : track.seed01,
        thrusterAlpha,
        reduced ? 0 : safeTime,
        track.seed01,
      );
    }

    const focusX = s.workPos
      ? safeSidekickDeltaS(view, s.workPos, circ)
      : dx + Math.cos(track.yawRad) * 0.85;
    const focusY = s.workPos ? s.workPos.u - view.u : dy + Math.sin(track.yawRad) * 0.85;
    const focusZ = s.workPos ? s.workPos.h - view.h : dz;

    if (isDigging && Number.isFinite(focusX + focusY + focusZ)) {
      const ramp = track.workRamp * fade;
      if (effectInstances < effectCap) {
        writeEffectInstance(
          effectStorageOut,
          effectInstances++,
          focusX,
          focusY,
          focusZ + 0.08,
          SIDEKICK_EFFECT_KIND.workCollar,
          0,
          0,
          1,
          0.62,
          track.seed01,
          0.78 * ramp,
          reduced ? 0 : safeTime,
          track.seed01,
        );
      }

      const maxSparks = reduced ? Math.min(4, budget.maxSparksPerDrone) : budget.maxSparksPerDrone;
      for (let k = 0; k < maxSparks && effectInstances < effectCap; k++) {
        const s0 = hash01(track.seedU32 + k * 7919 + 17);
        const s1 = hash01(track.seedU32 + k * 104729 + 53);
        const s2 = hash01(track.seedU32 + k * 15485863 + 97);
        const cycleRate = reduced ? 0 : 1.45 + s2 * 1.1;
        const life = reduced ? 0.35 + s0 * 0.35 : (safeTime * cycleRate + s0) % 1;
        const angle = s1 * TWO_PI + (reduced ? 0 : safeTime * 0.4 * (s2 - 0.5));
        const speedHoriz = 0.85 + s2 * 1.55;
        const speedVert = 1.6 + s0 * 1.9;
        const t = life * 0.58;
        const px = focusX + Math.cos(angle) * speedHoriz * t;
        const py = focusY + Math.sin(angle) * speedHoriz * t;
        const pz = Math.max(focusZ + 0.04, focusZ + speedVert * t - 2.9 * t * t);
        const vx = Math.cos(angle) * speedHoriz;
        const vy = Math.sin(angle) * speedHoriz;
        const vz = speedVert - 5.8 * t;
        const fadeOut = (1 - life) * (life < 0.12 ? life / 0.12 : 1);
        writeEffectInstance(
          effectStorageOut,
          effectInstances++,
          px,
          py,
          pz,
          SIDEKICK_EFFECT_KIND.spark,
          vx,
          vy,
          vz,
          0.09 + s1 * 0.06,
          s2,
          clamp01(fadeOut * 1.15) * ramp,
          life,
          s0,
        );
        sparkCount++;
      }

      const maxDust = reduced ? Math.min(3, budget.maxDustPerDrone) : budget.maxDustPerDrone;
      for (let k = 0; k < maxDust && effectInstances < effectCap; k++) {
        const d0 = hash01(track.seedU32 + k * 3571 + 401);
        const d1 = hash01(track.seedU32 + k * 27644437 + 811);
        const d2 = hash01(track.seedU32 + k * 65537 + 1223);
        const rate = reduced ? 0 : 0.48 + d2 * 0.25;
        const life = reduced ? 0.4 + d0 * 0.3 : (safeTime * rate + d0) % 1;
        const angle = d1 * TWO_PI;
        const spread = 0.25 + life * (0.85 + d2 * 0.55);
        const px = focusX + Math.cos(angle) * spread;
        const py = focusY + Math.sin(angle) * spread;
        const pz = focusZ + 0.12 + life * (0.75 + d0 * 0.45);
        const radius = 0.26 + life * (0.42 + d1 * 0.2);
        const dustAlpha = (1 - life) * (life < 0.2 ? life / 0.2 : 1) * 0.42 * ramp;
        writeEffectInstance(
          effectStorageOut,
          effectInstances++,
          px,
          py,
          pz,
          SIDEKICK_EFFECT_KIND.dust,
          0,
          0,
          1,
          radius,
          d2,
          dustAlpha,
          life,
          d1,
        );
        dustCount++;
      }
    } else if (isSurveying && budget.allowScanPulse && effectInstances < effectCap) {
      const scanLife = reduced ? 0.45 : (safeTime * 0.55 + track.seed01) % 1;
      const scanRadius = 0.65 + scanLife * 2.4;
      const scanAlpha = (1 - scanLife) * 0.7 * track.workRamp * fade;
      writeEffectInstance(
        effectStorageOut,
        effectInstances++,
        dx,
        dy,
        dz + hullLiftM * 0.45,
        SIDEKICK_EFFECT_KIND.surveyWave,
        0,
        0,
        1,
        scanRadius,
        track.seed01,
        scanAlpha,
        scanLife,
        track.seed01,
      );
    }
  }

  effectUniformsOut[0] = effectInstances;
  effectUniformsOut[1] = safeTime;
  effectUniformsOut[2] = anyReduced ? 1 : 0;
  effectUniformsOut[3] = SIDEKICK_PULSE_HZ;
  effectUniformsOut[4] = ring.radiusM;
  effectUniformsOut[5] = view.h;
  effectUniformsOut[6] = SIDEKICK_HDR_CAP;
  effectUniformsOut[7] = droneCount;

  return {
    droneCount,
    modelInstances,
    effectInstances,
    sparkCount,
    dustCount,
    badgeCount,
  };
}
