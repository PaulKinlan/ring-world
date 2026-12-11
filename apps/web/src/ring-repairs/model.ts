// Pure model, save persistence, lighting readout, and overhead arch camera aim math for
// `?flags=ring-repairs` (task `web-ring-repairs`, #4938, design 55).
import {
  absS,
  floorMod,
  type LightFaultOptions,
  type LightSample,
  LOOK_PITCH_LIMIT_RAD,
  type RingFault,
  type RingFaultId,
  type RingKey,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { lightAtWithFaultsInto } from '@arcward/light';
import { ringKey } from '@arcward/ringspec';
import {
  checkSiteProximity,
  createRingRepairLog,
  type FaultRepairState,
  parseRepairSnapshot,
  type RepairRejectReason,
  type RepairWorkOutcome,
  type RingRepairLog,
} from '@arcward/sim';
import {
  describeRingFaults,
  type RingContext,
  type RingFaultDetail,
  type RingFaultScale,
  ringContext,
} from '@arcward/worldgen';

function isValidRingPos(pos: unknown): pos is RingPos {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return false;
  const p = pos as RingPos;
  return (
    typeof p.ts0 === 'number' &&
    Number.isFinite(p.ts0) &&
    typeof p.s === 'number' &&
    Number.isFinite(p.s) &&
    typeof p.u === 'number' &&
    Number.isFinite(p.u) &&
    typeof p.h === 'number' &&
    Number.isFinite(p.h)
  );
}

const TWO_PI = 2 * Math.PI;
const ARTIFICIAL_SEGMENTS = 24;
const ARCH_SPINE_RATIO = 0.72;
const ARCH_PLATE_RATIO = 0.76;
const ARCH_CORRIDOR_RATIO = 0.9;

/** Storage subset needed by ring repairs (`localStorage` fits). */
export interface RingRepairStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Local storage key under which one ring's repair snapshot is persisted. */
export function storageKeyFor(key: RingKey | string): string {
  return `arcward.ring-repairs.v1:${key}`;
}

export interface FaultRowView {
  readonly fault: RingFault;
  readonly detail: RingFaultDetail;
  readonly state: FaultRepairState;
  readonly title: string;
  readonly kindLabel: string;
  readonly scaleLabel: string;
  readonly accessNote: string;
  readonly workDone: number;
  readonly workNeeded: number;
  readonly progress: number;
  readonly percent: number;
  readonly completed: boolean;
  readonly distanceM: number;
  readonly distanceLabel: string;
  readonly insideSite: boolean;
  readonly currentStep: string | null;
  readonly stepLabel: string | null;
  readonly workPerStep: number;
  readonly stepDurationS: number;
  readonly cooldownLeftS: number;
}

export interface SiteWorkPromptView {
  readonly faultId: RingFaultId;
  readonly title: string;
  readonly scaleLabel: string;
  readonly actionId: string;
  readonly actionLabel: string;
  readonly workDone: number;
  readonly workNeeded: number;
  readonly workPerStep: number;
  readonly percent: number;
  readonly cooldownLeftS: number;
  readonly distanceM: number;
  readonly stepsRemaining: number;
}

export interface RingRepairsSnapshotView {
  readonly isPristine: boolean;
  readonly hasFaults: boolean;
  readonly totalCount: number;
  readonly repairedCount: number;
  readonly totalWorkDone: number;
  readonly totalWorkNeeded: number;
  readonly artificialMask: number;
  readonly rows: readonly FaultRowView[];
  readonly sitePrompt: SiteWorkPromptView | null;
}

export interface RepairCompletionNotice {
  readonly fault: RingFault;
  readonly detail: RingFaultDetail;
  readonly artificialMask: number;
  readonly segmentIndices: readonly number[];
  readonly lightOptions: LightFaultOptions;
}

const SCALE_LABELS: Readonly<Record<RingFaultScale, string>> = {
  solo: 'Solo',
  party: 'Party',
  community: 'Community',
};

const STEP_LABELS: Readonly<Record<string, string>> = {
  'isolate-bus': 'Isolate bus',
  'replace-emitter': 'Replace emitter',
  'rebalance-rail': 'Rebalance rail',
  'restore-power': 'Restore power',
  'unlock-brake': 'Unlock brake',
  'clear-bearing': 'Clear bearing',
  'sync-drive': 'Sync drive',
  'release-plate': 'Release plate',
  'inspect-break': 'Inspect break',
  'weld-guideway': 'Weld guideway',
  'align-coil': 'Align coil',
  'energise-span': 'Energise span',
};

const REASONS: Readonly<Record<RepairRejectReason, string>> = {
  'unknown-fault': 'That fault is no longer on this ring.',
  'already-repaired': 'This fault is already repaired.',
  'invalid-amount': 'Repair work amount is invalid.',
  'invalid-time': 'Ring clock unavailable here.',
  'invalid-pos': 'Move slightly and try again.',
  'too-far': 'Move closer to the repair site to do this work.',
  cooldown: 'Team systems resetting — wait a moment before the next step.',
};

export function formatDistanceM(distanceM: number): string {
  if (!Number.isFinite(distanceM) || distanceM < 0) return '—';
  if (distanceM < 1_000) return `${Math.round(distanceM)} m`;
  if (distanceM < 10_000) return `${(distanceM / 1_000).toFixed(1)} km`;
  return `${Math.round(distanceM / 1_000)} km`;
}

export function formatStepActionLabel(actionId: string | null | undefined): string {
  if (!actionId) return 'Perform repair work';
  const mapped = STEP_LABELS[actionId];
  if (mapped) return mapped;
  const words = actionId.replace(/-/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Perform repair work';
}

export function formatFaultTitle(fault: RingFault): string {
  switch (fault.kind) {
    case 'light-segment': {
      const seg = fault.span.segmentIndex;
      const segLabel = seg !== undefined ? ` #${seg + 1}` : '';
      return `Sky Segment${segLabel}`;
    }
    case 'shadow-plate': {
      const idx = fault.span.plateIndex;
      const plateLabel = idx !== undefined ? ` #${idx + 1}` : '';
      const mode =
        fault.span.plateState === 'permanent-day'
          ? ' (stuck open)'
          : fault.span.plateState === 'permanent-night'
            ? ' (stuck closed)'
            : '';
      return `Shadow Plate${plateLabel}${mode}`;
    }
    case 'transit-line': {
      const raw = fault.id.replace(/^tl-/, '');
      const num = Number.parseInt(raw, 10);
      return Number.isFinite(num) ? `Transit Break #${num + 1}` : 'Transit Break';
    }
  }
}

export function formatFaultKindLabel(fault: RingFault): string {
  switch (fault.kind) {
    case 'light-segment':
      return 'Artificial sky arc';
    case 'shadow-plate':
      return 'Shade vane lock';
    case 'transit-line':
      return 'Corridor gap';
  }
}

export function repairReasonText(
  reason: RepairRejectReason | undefined,
  cooldownLeftS?: number,
): string {
  if (
    reason === 'cooldown' &&
    typeof cooldownLeftS === 'number' &&
    Number.isFinite(cooldownLeftS)
  ) {
    const secs = Math.max(1, Math.ceil(cooldownLeftS));
    return `Resetting tools — ready in ${secs} s.`;
  }
  return (reason && REASONS[reason]) || 'Could not apply repair work. Try again.';
}

/**
 * Returns every Scheme C segment index (`0..23`) covered by a `'light-segment'` fault.
 */
export function repairSegmentIndices(fault: RingFault): number[] {
  if (fault.kind !== 'light-segment') return [];
  const seg = fault.span.segmentIndex;
  if (seg === undefined || !Number.isInteger(seg) || seg < 0 || seg >= ARTIFICIAL_SEGMENTS) {
    return [];
  }
  const count = Math.max(1, Math.round(fault.span.lengthNorm * ARTIFICIAL_SEGMENTS));
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    out.push((seg + i) % ARTIFICIAL_SEGMENTS);
  }
  return out;
}

/**
 * Computes `[yaw, pitch]` (radians) in `@arcward/core` local camera coordinates that points up
 * toward the overhead arch / luminous axis where the repaired fault visually resolves.
 */
export function computeOverheadArchLook(
  spec: Pick<RingSpec, 'radiusM' | 'circumferenceM'>,
  playerPos: RingPos,
  currentLook: readonly [number, number],
  fault: RingFault,
): [number, number] {
  const safeR = Number.isFinite(spec.radiusM) && spec.radiusM > 1 ? spec.radiusM : 1_000_000;
  const safeC =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 1
      ? spec.circumferenceM
      : safeR * TWO_PI;
  const camYaw = Number.isFinite(currentLook[0]) ? floorMod(currentLook[0], TWO_PI) : 0;
  // Cap upward arch gaze near ~54° (0.95 rad) so both the overhead luminous spine/arch and the
  // curving ring band stay clearly framed without staring straight up into the zenith pole.
  const maxPitch = Math.min(LOOK_PITCH_LIMIT_RAD - 0.04, 0.95);

  const targetSNorm = floorMod(fault.span.startNorm + fault.span.lengthNorm * 0.5, 1);
  const camSNorm = isValidRingPos(playerPos)
    ? floorMod(absS(playerPos), safeC) / safeC
    : targetSNorm;

  // Signed angular distance along ring into [-0.5, 0.5] cycles.
  const deltaNorm = floorMod(targetSNorm - camSNorm + 0.5, 1) - 0.5;
  const phi = deltaNorm * TWO_PI;

  const q =
    fault.kind === 'light-segment'
      ? ARCH_SPINE_RATIO
      : fault.kind === 'shadow-plate'
        ? ARCH_PLATE_RATIO
        : ARCH_CORRIDOR_RATIO;
  const camH = isValidRingPos(playerPos) ? playerPos.h : 0;
  const camU = isValidRingPos(playerPos) ? playerPos.u : 0;

  const dx = q * safeR * Math.sin(phi);
  const dy = -camU;
  const dz = safeR - camH - q * safeR * Math.cos(phi);
  const horiz = Math.hypot(dx, dy);

  // When near the fault's ring longitude (`|dx| < 0.025 * R`), keep facing cleanly along the ring
  // arch rather than snapping 90° sideways solely because `u` sits off centerline, while tilting
  // clearly skyward toward the overhead spine / arch span.
  const minPitch = fault.kind === 'transit-line' ? 0.36 : 0.62;
  if (Math.abs(dx) < safeR * 0.025 && dz > 0) {
    const pitch = Math.min(maxPitch, Math.max(currentLook[1] || 0, 0.78));
    return [camYaw, pitch];
  }

  const rawYaw = Math.atan2(dy, dx);
  const yaw = Number.isFinite(rawYaw) ? floorMod(rawYaw, TWO_PI) : camYaw;
  const rawPitch = Math.atan2(Math.max(dz, horiz * Math.tan(minPitch)), Math.max(horiz, 1e-6));
  const pitch = Math.min(maxPitch, Math.max(minPitch, rawPitch));
  return [yaw, pitch];
}

function loadSnapshotSafe(
  storage: RingRepairStorage | null,
  key: RingKey,
  log: RingRepairLog,
): void {
  if (!storage || log.faults.length === 0) return;
  try {
    const raw = storage.getItem(storageKeyFor(key));
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    const clean = parseRepairSnapshot(parsed);
    if (!clean || !log.importSnapshot(clean)) {
      return;
    }
  } catch {
    // Ignore malformed/blocked storage entries so recovery never fails boot.
  }
}

function persistSnapshotSafe(
  storage: RingRepairStorage | null,
  key: RingKey,
  log: RingRepairLog,
): void {
  if (!storage || log.faults.length === 0) return;
  try {
    const snap = log.exportSnapshot();
    if (snap.entries.length === 0 && snap.repaired.length === 0) {
      storage.removeItem(storageKeyFor(key));
      return;
    }
    storage.setItem(storageKeyFor(key), JSON.stringify(snap));
  } catch {
    // Ignore quota or sandboxed storage errors cleanly.
  }
}

export interface RingRepairsControllerOptions {
  readonly storage?: RingRepairStorage | null;
  readonly contextFor?: (spec: RingSpec) => RingContext;
}

export interface RingRepairsController {
  readonly spec: RingSpec;
  readonly key: RingKey;
  readonly details: readonly RingFaultDetail[];
  readonly hasFaults: boolean;
  updateView(pos: RingPos, nowS: number): void;
  snapshot(pos?: RingPos, nowS?: number): RingRepairsSnapshotView;
  performWorkStep(faultId: RingFaultId, pos: RingPos, nowS: number): RepairWorkOutcome;
  artificialMask(): number;
  lightFaultOptions(): LightFaultOptions;
  sampleLightAtFault(faultId: RingFaultId, timeS?: number): LightSample;
  onComplete(listener: (notice: RepairCompletionNotice) => void): () => void;
  destroy(): void;
}

export function createRingRepairsController(
  spec: RingSpec,
  options: RingRepairsControllerOptions = {},
): RingRepairsController {
  const key = ringKey(spec);
  const ctx = options.contextFor ? options.contextFor(spec) : ringContext(spec);
  const details = describeRingFaults(ctx);
  const detailById = new Map<RingFaultId, RingFaultDetail>();
  const faults: RingFault[] = [];
  for (const d of details) {
    detailById.set(d.fault.id, d);
    faults.push(d.fault);
  }

  const log = createRingRepairLog(key, spec, faults);
  const storage = options.storage ?? null;
  const listeners = new Set<(notice: RepairCompletionNotice) => void>();

  // Pristine rings keep zero saved entries in storage.
  loadSnapshotSafe(storage, key, log);

  let lastPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let lastTimeS = 0;

  const offLog = log.onRepairEvent((ev) => {
    persistSnapshotSafe(storage, key, log);
    if (ev.type === 'repairComplete') {
      const detail = detailById.get(ev.faultId);
      if (!detail) return;
      const notice: RepairCompletionNotice = {
        fault: ev.fault,
        detail,
        artificialMask: log.artificialRepairedMask(),
        segmentIndices: repairSegmentIndices(ev.fault),
        lightOptions: ev.lightOptions,
      };
      for (const fn of listeners) fn(notice);
    }
  });

  return {
    spec,
    key,
    details,
    hasFaults: details.length > 0,

    updateView(pos, nowS) {
      if (isValidRingPos(pos)) lastPos = pos;
      if (typeof nowS === 'number' && Number.isFinite(nowS) && nowS >= 0) {
        lastTimeS = nowS;
      }
    },

    snapshot(pos = lastPos, nowS = lastTimeS) {
      if (details.length === 0) {
        return {
          isPristine: true,
          hasFaults: false,
          totalCount: 0,
          repairedCount: 0,
          totalWorkDone: 0,
          totalWorkNeeded: 0,
          artificialMask: 0,
          rows: [],
          sitePrompt: null,
        };
      }
      const states = log.allRepairStates(nowS);
      const rows: FaultRowView[] = [];
      let repairedCount = 0;
      let totalWorkDone = 0;
      let totalWorkNeeded = 0;
      let bestPrompt: SiteWorkPromptView | null = null;
      let bestPromptDist = Number.POSITIVE_INFINITY;

      for (const st of states) {
        const detail = detailById.get(st.fault.id);
        if (!detail) continue;
        const prox = isValidRingPos(pos)
          ? checkSiteProximity(pos, st.fault.site.pos, spec.circumferenceM, st.siteRadiusM)
          : { inside: false, distanceM: Number.POSITIVE_INFINITY };

        const title = formatFaultTitle(st.fault);
        const scaleLabel = SCALE_LABELS[detail.scale];
        const stepLabel = st.currentStep ? formatStepActionLabel(st.currentStep) : null;
        if (st.completed) repairedCount++;
        totalWorkDone += st.workDone;
        totalWorkNeeded += st.workNeeded;

        rows.push({
          fault: st.fault,
          detail,
          state: st,
          title,
          kindLabel: formatFaultKindLabel(st.fault),
          scaleLabel,
          accessNote: detail.accessNote,
          workDone: st.workDone,
          workNeeded: st.workNeeded,
          progress: st.progress,
          percent: Math.round(st.progress * 100),
          completed: st.completed,
          distanceM: prox.distanceM,
          distanceLabel: formatDistanceM(prox.distanceM),
          insideSite: prox.inside,
          currentStep: st.currentStep,
          stepLabel,
          workPerStep: st.workPerStep,
          stepDurationS: st.stepDurationS,
          cooldownLeftS: st.cooldownLeftS,
        });

        if (!st.completed && prox.inside && prox.distanceM < bestPromptDist) {
          bestPromptDist = prox.distanceM;
          bestPrompt = {
            faultId: st.fault.id,
            title,
            scaleLabel,
            actionId: st.currentStep ?? 'work',
            actionLabel: stepLabel ?? 'Perform repair work',
            workDone: st.workDone,
            workNeeded: st.workNeeded,
            workPerStep: st.workPerStep,
            percent: Math.round(st.progress * 100),
            cooldownLeftS: st.cooldownLeftS,
            distanceM: prox.distanceM,
            stepsRemaining: st.stepsRemaining,
          };
        }
      }

      return {
        isPristine: false,
        hasFaults: true,
        totalCount: rows.length,
        repairedCount,
        totalWorkDone,
        totalWorkNeeded,
        artificialMask: log.artificialRepairedMask(),
        rows,
        sitePrompt: bestPrompt,
      };
    },

    performWorkStep(faultId, pos, nowS) {
      return log.performWorkStep(faultId, pos, nowS);
    },

    artificialMask() {
      return log.artificialRepairedMask();
    },

    lightFaultOptions() {
      return log.lightFaultOptions();
    },

    sampleLightAtFault(faultId, timeS = 0) {
      const detail = detailById.get(faultId);
      const targetS = detail
        ? floorMod(detail.fault.span.startNorm + detail.fault.span.lengthNorm * 0.5, 1) *
          spec.circumferenceM
        : absS(lastPos);
      const out: LightSample = { sunDirLocal: [0, 0, 1], sunVisible: 0, skyLight: 0 };
      return lightAtWithFaultsInto(
        spec,
        targetS,
        detail ? detail.fault.site.pos.u : 0,
        timeS,
        out,
        log.lightFaultOptions(),
        log.artificialRepairedMask(),
      );
    },

    onComplete(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    destroy() {
      offLog();
      listeners.clear();
    },
  };
}
