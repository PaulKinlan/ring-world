// Pump-basin repair progression, single-once source event, compact save parsing/serialization,
// bounded O(1) catch-up controller, and safe returning-player helpers (#5988).
import type { Ground, RingKey, RingPos, RingSpec, Water } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import { checkSiteProximity, isValidRingPos } from '../ring-repairs/steps.ts';
import {
  advancePumpBasinState,
  computePumpPoolSurfaceM,
  createPumpBasinGround,
  createPumpBasinWater,
  resolvePumpBasinSite,
} from './basin.ts';
import {
  PUMP_BASIN_ACTION_SEQUENCE,
  PUMP_BASIN_FAULT_ID,
  PUMP_BASIN_MAX_SAVE_BYTES,
  PUMP_BASIN_SNAPSHOT_VERSION,
  PUMP_BASIN_STEP_DURATION_S,
  PUMP_BASIN_WORK_NEEDED,
  PUMP_BASIN_WORK_PER_STEP,
  type PumpBasinDynamicState,
  type PumpBasinEvent,
  type PumpBasinEventListener,
  type PumpBasinSite,
  type PumpBasinSnapshot,
  type PumpBasinStepOutcome,
  type PumpBasinView,
  type PumpRepairRejectReason,
} from './types.ts';

const BANNED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function clamp01(v: number): number {
  return v < 0 ? 0 : Math.min(v, 1);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasSafeKeys(obj: Record<string, unknown>): boolean {
  for (const k of Object.keys(obj)) {
    if (BANNED_KEYS.has(k)) return false;
  }
  return true;
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function safeFiniteOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  return raw;
}

/**
 * Validates and normalizes persisted pump-basin JSON into `PumpBasinSnapshot`.
 * Handles both canonical v1 snapshots and older pre-v1 `{ completedAtS }` / `ring-repairs`
 * migration payloads safely; returns `null` on malformed or prototype-polluted inputs.
 */
export function parsePumpBasinSnapshot(
  raw: unknown,
  expectedRingKey?: RingKey,
): PumpBasinSnapshot | null {
  if (!isPlainRecord(raw) || !hasSafeKeys(raw)) return null;
  const ringVal = own(raw, 'ringKey');
  const safeRingKey =
    typeof ringVal === 'string' && ringVal.length > 0 && ringVal.length <= 256
      ? ringVal
      : expectedRingKey;
  if (!safeRingKey || (expectedRingKey !== undefined && safeRingKey !== expectedRingKey)) {
    return null;
  }

  const ver = own(raw, 'version');
  if (ver === PUMP_BASIN_SNAPSHOT_VERSION && own(raw, 'workDone') !== undefined) {
    const faultVal = own(raw, 'faultId');
    const faultId =
      typeof faultVal === 'string' && faultVal.length > 0 ? faultVal : PUMP_BASIN_FAULT_ID;
    const workRaw = own(raw, 'workDone');
    const stepsRaw = own(raw, 'stepsCompleted');
    const fillRaw = own(raw, 'fillProgress');
    if (
      typeof workRaw !== 'number' ||
      !Number.isFinite(workRaw) ||
      workRaw < 0 ||
      typeof stepsRaw !== 'number' ||
      !Number.isInteger(stepsRaw) ||
      stepsRaw < 0 ||
      typeof fillRaw !== 'number' ||
      !Number.isFinite(fillRaw)
    ) {
      return null;
    }
    const lastActionS = safeFiniteOrNull(own(raw, 'lastActionS'));
    const completedAtS = safeFiniteOrNull(own(raw, 'completedAtS'));
    const lastUpdatedAtS = safeFiniteOrNull(own(raw, 'lastUpdatedAtS'));
    const sourceRecorded = own(raw, 'sourceRecorded') === true || completedAtS !== null;
    const clampedWork = Math.min(workRaw, PUMP_BASIN_WORK_NEEDED);
    const clampedSteps = Math.min(stepsRaw, PUMP_BASIN_ACTION_SEQUENCE.length);

    return {
      version: PUMP_BASIN_SNAPSHOT_VERSION,
      ringKey: safeRingKey,
      faultId,
      workDone: clampedWork,
      stepsCompleted: clampedSteps,
      lastActionS,
      completedAtS,
      lastUpdatedAtS,
      fillProgress: completedAtS !== null ? clamp01(fillRaw) : 0,
      sourceRecorded,
    };
  }

  // Graceful older pre-v1 migration: accept minimal `{ ringKey, completedAtS, entries? }`.
  const legacyEntries = own(raw, 'entries');
  if (Array.isArray(legacyEntries)) {
    for (const item of legacyEntries) {
      if (!isPlainRecord(item) || !hasSafeKeys(item)) continue;
      if (own(item, 'faultId') !== PUMP_BASIN_FAULT_ID) continue;
      const done = own(item, 'workDone');
      const steps = own(item, 'stepsCompleted');
      const compAt = safeFiniteOrNull(own(item, 'completedAtS'));
      const lastAct = safeFiniteOrNull(own(item, 'lastActionS'));
      return {
        version: PUMP_BASIN_SNAPSHOT_VERSION,
        ringKey: safeRingKey,
        faultId: PUMP_BASIN_FAULT_ID,
        workDone:
          typeof done === 'number' && Number.isFinite(done) && done >= 0
            ? Math.min(done, PUMP_BASIN_WORK_NEEDED)
            : compAt !== null
              ? PUMP_BASIN_WORK_NEEDED
              : 0,
        stepsCompleted:
          typeof steps === 'number' && Number.isInteger(steps) && steps >= 0
            ? Math.min(steps, PUMP_BASIN_ACTION_SEQUENCE.length)
            : compAt !== null
              ? PUMP_BASIN_ACTION_SEQUENCE.length
              : 0,
        lastActionS: lastAct,
        completedAtS: compAt,
        lastUpdatedAtS: compAt,
        fillProgress: compAt !== null ? 0 : 0,
        sourceRecorded: compAt !== null,
      };
    }
  }

  const legacyComp = safeFiniteOrNull(own(raw, 'completedAtS'));
  if (legacyComp !== null && legacyComp >= 0) {
    const legacyFill = own(raw, 'fillProgress');
    return {
      version: PUMP_BASIN_SNAPSHOT_VERSION,
      ringKey: safeRingKey,
      faultId: PUMP_BASIN_FAULT_ID,
      workDone: PUMP_BASIN_WORK_NEEDED,
      stepsCompleted: PUMP_BASIN_ACTION_SEQUENCE.length,
      lastActionS: legacyComp,
      completedAtS: legacyComp,
      lastUpdatedAtS: legacyComp,
      fillProgress:
        typeof legacyFill === 'number' && Number.isFinite(legacyFill) ? clamp01(legacyFill) : 0,
      sourceRecorded: true,
    };
  }

  return null;
}

export interface PumpBasinControllerOptions {
  readonly baseGround?: Ground | null;
  readonly baseWater?: Water | null;
  readonly initialSnapshot?: PumpBasinSnapshot | null;
}

export interface PumpBasinController {
  readonly spec: RingSpec;
  readonly ringKey: RingKey;
  readonly site: PumpBasinSite;
  readonly ground: Ground;
  readonly water: Water;
  readonly state: Readonly<PumpBasinDynamicState>;
  performWorkStep(pos: RingPos, nowS: number): PumpBasinStepOutcome;
  stepAt(nowS: number): void;
  exportSnapshot(): PumpBasinSnapshot | null;
  importSnapshot(raw: unknown): boolean;
  viewSnapshot(playerPos?: RingPos, nowS?: number): PumpBasinView;
  onEvent(listener: PumpBasinEventListener): () => void;
}

function rejectStep(
  reason: PumpRepairRejectReason,
  state: Readonly<PumpBasinDynamicState>,
  extra?: { readonly distanceM?: number; readonly cooldownLeftS?: number },
): PumpBasinStepOutcome {
  return {
    ok: false,
    reason,
    workDone: state.workDone,
    workNeeded: PUMP_BASIN_WORK_NEEDED,
    completed: state.completed,
    completedJustNow: false,
    ...(extra?.distanceM !== undefined ? { distanceM: extra.distanceM } : {}),
    ...(extra?.cooldownLeftS !== undefined ? { cooldownLeftS: extra.cooldownLeftS } : {}),
  };
}

/**
 * Pure deterministic controller for one ring's `#5988` bounded pump basin:
 * handles site resolution, proximity + cadence repair steps, once-only completion event,
 * O(1) bounded hydraulic fill, and safe compact snapshot import/export.
 */
function safeRingKey(spec: RingSpec): RingKey {
  try {
    return ringKey(spec);
  } catch {
    return typeof spec?.name === 'string' && spec.name.length > 0 ? spec.name : 'invalid-ring';
  }
}

export function createPumpBasinController(
  spec: RingSpec,
  options: PumpBasinControllerOptions = {},
): PumpBasinController {
  const key = safeRingKey(spec);
  const baseGround = options.baseGround ?? null;
  const baseWater = options.baseWater ?? null;
  const site = resolvePumpBasinSite(spec, key, baseGround, baseWater);

  const state: PumpBasinDynamicState = {
    workDone: 0,
    stepsCompleted: 0,
    lastActionS: null,
    completed: false,
    completedAtS: null,
    lastUpdatedAtS: null,
    fillProgress: 0,
    sourceRecorded: false,
  };

  let equilibriumEmitted = false;
  const listeners = new Set<PumpBasinEventListener>();

  const emit = (ev: PumpBasinEvent): void => {
    for (const fn of listeners) fn(ev);
  };

  const applyCleanSnapshot = (snap: PumpBasinSnapshot): boolean => {
    if (snap.ringKey !== key) return false;
    state.workDone = snap.workDone;
    state.stepsCompleted = snap.stepsCompleted;
    state.lastActionS = snap.lastActionS;
    state.completed = snap.completedAtS !== null;
    state.completedAtS = snap.completedAtS;
    state.lastUpdatedAtS = snap.lastUpdatedAtS;
    state.fillProgress = state.completed ? clamp01(snap.fillProgress) : 0;
    state.sourceRecorded = snap.sourceRecorded || state.completed;
    equilibriumEmitted = state.fillProgress >= 1;
    return true;
  };

  if (options.initialSnapshot) {
    applyCleanSnapshot(options.initialSnapshot);
  }

  const wrappedGround =
    baseGround && site.supported
      ? createPumpBasinGround(site, baseGround, spec.circumferenceM)
      : (baseGround ??
        createPumpBasinGround(
          site,
          { heightAt: () => 0, sweepCapsule: (_f, t) => ({ pos: t }) },
          spec.circumferenceM,
        ));
  const wrappedWater = createPumpBasinWater(
    site,
    wrappedGround,
    spec.circumferenceM,
    () => (site.supported && state.completed ? state.fillProgress : 0),
    baseWater,
  );

  return {
    spec,
    ringKey: key,
    site,
    ground: wrappedGround,
    water: wrappedWater,
    state,

    performWorkStep(pos: RingPos, nowS: number): PumpBasinStepOutcome {
      if (!site.supported) return rejectStep('unsupported', state);
      if (state.completed) return rejectStep('already-repaired', state);
      if (typeof nowS !== 'number' || !Number.isFinite(nowS) || nowS < 0) {
        return rejectStep('invalid-time', state);
      }
      if (!isValidRingPos(pos)) {
        return rejectStep('invalid-pos', state);
      }

      const prox = checkSiteProximity(
        pos,
        site.workSitePos,
        spec.circumferenceM,
        site.workSiteRadiusM,
      );
      if (!prox.inside) {
        return rejectStep('too-far', state, { distanceM: prox.distanceM });
      }

      if (state.lastActionS !== null) {
        const elapsed = nowS - state.lastActionS;
        if (elapsed >= 0 && elapsed < PUMP_BASIN_STEP_DURATION_S) {
          return rejectStep('cooldown', state, {
            distanceM: prox.distanceM,
            cooldownLeftS: PUMP_BASIN_STEP_DURATION_S - elapsed,
          });
        }
      }

      const stepIdx = state.stepsCompleted;
      const actionId =
        PUMP_BASIN_ACTION_SEQUENCE[Math.min(stepIdx, PUMP_BASIN_ACTION_SEQUENCE.length - 1)] ??
        'energise-pump';

      state.stepsCompleted = stepIdx + 1;
      state.workDone = Math.min(PUMP_BASIN_WORK_NEEDED, state.workDone + PUMP_BASIN_WORK_PER_STEP);
      state.lastActionS = nowS;

      const finished =
        state.stepsCompleted >= PUMP_BASIN_ACTION_SEQUENCE.length ||
        state.workDone >= PUMP_BASIN_WORK_NEEDED;

      emit({
        type: 'pumpStep',
        ringKey: key,
        faultId: site.faultId,
        atS: nowS,
        fillProgress: state.fillProgress,
        actionId,
      });

      let completedJustNow = false;
      if (finished && !state.completed) {
        state.completed = true;
        state.completedAtS = nowS;
        state.lastUpdatedAtS = nowS;
        state.fillProgress = 0;
        if (!state.sourceRecorded) {
          state.sourceRecorded = true;
          completedJustNow = true;
          try {
            obs.event('pump-basin.repaired', {
              ringKey: key,
              faultId: site.faultId,
              atS: Math.round(nowS * 100) / 100,
            });
          } catch {
            // Never let telemetry failures abort simulation repair state.
          }
          emit({
            type: 'pumpStarted',
            ringKey: key,
            faultId: site.faultId,
            atS: nowS,
            fillProgress: 0,
            actionId,
          });
        }
      }

      return {
        ok: true,
        actionId,
        workDone: state.workDone,
        workNeeded: PUMP_BASIN_WORK_NEEDED,
        completed: state.completed,
        distanceM: prox.distanceM,
        completedJustNow,
      };
    },

    stepAt(nowS: number): void {
      if (!site.supported || !state.completed) return;
      advancePumpBasinState(state, nowS);
      if (!equilibriumEmitted && state.fillProgress >= 1) {
        equilibriumEmitted = true;
        emit({
          type: 'pumpEquilibrium',
          ringKey: key,
          faultId: site.faultId,
          atS: nowS,
          fillProgress: 1,
        });
      }
    },

    exportSnapshot(): PumpBasinSnapshot | null {
      if (state.stepsCompleted === 0 && !state.completed && state.workDone === 0) {
        return null;
      }
      const snap: PumpBasinSnapshot = {
        version: PUMP_BASIN_SNAPSHOT_VERSION,
        ringKey: key,
        faultId: site.faultId,
        workDone: state.workDone,
        stepsCompleted: state.stepsCompleted,
        lastActionS: state.lastActionS,
        completedAtS: state.completedAtS,
        lastUpdatedAtS: state.lastUpdatedAtS,
        fillProgress: state.fillProgress,
        sourceRecorded: state.sourceRecorded,
      };
      const bytes = JSON.stringify(snap).length;
      if (bytes > PUMP_BASIN_MAX_SAVE_BYTES) {
        return null;
      }
      return snap;
    },

    importSnapshot(raw: unknown): boolean {
      const clean = parsePumpBasinSnapshot(raw, key);
      if (!clean) return false;
      return applyCleanSnapshot(clean);
    },

    viewSnapshot(playerPos?: RingPos, nowS = 0): PumpBasinView {
      const hasPos = isValidRingPos(playerPos);
      const prox =
        site.supported && hasPos
          ? checkSiteProximity(
              playerPos,
              site.workSitePos,
              spec.circumferenceM,
              site.workSiteRadiusM,
            )
          : { inside: false, distanceM: Number.POSITIVE_INFINITY };
      const cooldownLeftS =
        state.lastActionS !== null && Number.isFinite(nowS) && nowS >= state.lastActionS
          ? Math.max(0, PUMP_BASIN_STEP_DURATION_S - (nowS - state.lastActionS))
          : 0;
      const currentStep = state.completed
        ? null
        : (PUMP_BASIN_ACTION_SEQUENCE[
            Math.min(state.stepsCompleted, PUMP_BASIN_ACTION_SEQUENCE.length - 1)
          ] ?? null);
      const poolSurfaceM = state.completed
        ? computePumpPoolSurfaceM(site, state.fillProgress)
        : site.bedMinM;
      const maxDepthM = state.completed
        ? Math.max(0, (Number.isFinite(poolSurfaceM) ? poolSurfaceM : site.bedMinM) - site.bedMinM)
        : 0;

      return {
        supported: site.supported,
        reason: site.reason,
        faultId: site.faultId,
        workDone: state.workDone,
        workNeeded: PUMP_BASIN_WORK_NEEDED,
        stepsCompleted: state.stepsCompleted,
        currentStep,
        cooldownLeftS,
        insideWorkZone: prox.inside,
        distanceToSiteM: prox.distanceM,
        completed: state.completed,
        completedAtS: state.completedAtS,
        fillProgress: state.fillProgress,
        poolSurfaceM: Number.isFinite(poolSurfaceM) ? poolSurfaceM : site.bedMinM,
        maxDepthM,
        atOverflowEquilibrium: state.completed && state.fillProgress >= 1,
        workSitePos: site.workSitePos,
        ridgeCamPos: site.ridgeCamPos,
        ridgeCamLook: site.ridgeCamLook,
      };
    },

    onEvent(listener: PumpBasinEventListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
