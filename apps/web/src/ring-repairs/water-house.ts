// Water-house solo encounter state machine for `?flags=hero-landmarks,ring-repairs`
// (`#6499`, `docs/tasks/water-house-encounter.md`).
// Consumes `RingRepairsController` + `checkSiteProximity` + `setWaterHouseSite` without replacing
// the core repair model, inferring completion from sky light masks, or steering the camera.
import { absS, deltaPosS, floorMod, fromAbsS, type RingFaultId, type RingPos } from '@arcward/core';
import { checkSiteProximity, type RepairWorkOutcome } from '@arcward/sim';
import {
  formatDistanceM,
  type RingRepairStorage,
  type RingRepairsController,
  type RingRepairsSnapshotView,
  storageKeyFor,
} from './model.ts';

export const WATER_HOUSE_FAULT_ID: RingFaultId = 'ls-8';
export const WATER_HOUSE_SITE_TITLE = 'Water House';
const WATER_HOUSE_SEGMENT_TITLE = 'Sky Segment #9 (Solo)';
export const WATER_HOUSE_REPLAY_PATH =
  '/r/sill-weir/fon-bol/22.745,-29.768?t=0.35&look=180,-0.6&alt=1.7&class=small&terrainVersion=2&flags=hero-landmarks,ring-repairs';

/** Known deterministic ring keys for Sill Weir small terrainVersion=2 failing (`#6497` / `#6658`). */
export const WATER_HOUSE_PRIMARY_RING_KEYS: readonly string[] = [
  '1-dev:d1257431e23b586d:31e89f3b6ec5d7af',
  '1-dev:d1257431e23b586d:4905dbdbb0bf4874',
];

/** Door faces `+s` outside the 6.4 m x 8.4 m stone walls (`#6498`, `water-house-mesh.ts`). */
export const WATER_HOUSE_DOOR_OFFSET_S = 4.6;
const WATER_HOUSE_PATH_MAX_M = 1_600;
const WATER_HOUSE_APPROACH_RADIUS_M = 320;
const WATER_HOUSE_DOOR_CLOSE_M = 18;
const WATER_HOUSE_HALF_WALL_S = 3.1;
const WATER_HOUSE_HALF_WALL_U = 3.5;

const DEFAULT_SITE_RADIUS_M = 40;

function waterHouseStorageKey(ringKey: string): string {
  return `${storageKeyFor(ringKey)}:water-house`;
}

type WaterHousePhase =
  | 'hidden'
  | 'distant'
  | 'approaching'
  | 'threshold'
  | 'paused-away'
  | 'repaired'
  | 'revisiting';

interface WaterHouseEligibilityEnv {
  readonly flags: readonly string[];
  readonly shared?: boolean;
  readonly pathname?: string | null;
  readonly authoritativeShared?: boolean;
}

export interface WaterHouseSharedViewState {
  readonly sharedMode?: boolean;
  readonly readOnly?: boolean;
  readonly workInFlight?: boolean;
}

interface WaterHouseSiteMatch {
  readonly ringKey: string;
  readonly faultId: RingFaultId;
  readonly sitePos: RingPos;
  readonly doorPos: RingPos;
  readonly siteRadiusM: number;
  readonly circumferenceM: number;
}

interface WaterHousePersistedState {
  readonly scanned: boolean;
  readonly audioCued: boolean;
}

interface WaterHouseProximity {
  readonly horizM: number;
  readonly dh: number;
  readonly doorHorizM: number;
  readonly inSiteRadius: boolean;
  readonly atDoorThreshold: boolean;
  readonly insideWalls: boolean;
  readonly distanceLabel: string;
  readonly doorDistanceLabel: string;
  readonly directionLabel: string;
}

interface WaterHousePreviewClockInput {
  readonly ringRealTime?: boolean;
  readonly addressTimeT?: number;
  readonly viewPreviewing?: boolean;
}

export interface WaterHouseSnapshot {
  readonly visible: boolean;
  readonly phase: WaterHousePhase;
  readonly ringKey: string;
  readonly faultId: RingFaultId;
  readonly heading: string;
  readonly segmentTitle: string;
  readonly subtitle: string;
  readonly distanceLabel: string;
  readonly directionLabel: string;
  readonly atDoorThreshold: boolean;
  readonly inSiteRadius: boolean;
  readonly insideWalls: boolean;
  readonly previewBlocked: boolean;
  readonly scanned: boolean;
  readonly scanSummary: string;
  readonly completed: boolean;
  readonly stepsDone: number;
  readonly stepsTotal: number;
  readonly nextStepLabel: string;
  readonly cooldownLeftS: number;
  readonly canWork: boolean;
  readonly workActionLabel: string;
  readonly showLookArch: boolean;
  readonly replayUrl: string;
  readonly statusMessage: string;
  readonly sharedMode?: boolean;
  readonly readOnly?: boolean;
}

export function isSharedWorldPathname(pathname: string | null | undefined): boolean {
  if (typeof pathname !== 'string') return false;
  const trimmed = pathname.trim();
  return trimmed === '/w' || trimmed.startsWith('/w/');
}

export function isWaterHouseEligibleEnv(env: WaterHouseEligibilityEnv): boolean {
  if (!env.flags.includes('hero-landmarks') || !env.flags.includes('ring-repairs')) {
    return false;
  }
  const isSharedEnv =
    env.shared === true ||
    env.flags.includes('shared-worlds') ||
    isSharedWorldPathname(env.pathname);
  if (isSharedEnv) {
    return env.authoritativeShared === true;
  }
  return true;
}

export function isWaterHousePreviewClock(input: WaterHousePreviewClockInput): boolean {
  if (input.viewPreviewing === true) return true;
  if (
    input.ringRealTime === true &&
    typeof input.addressTimeT === 'number' &&
    Number.isFinite(input.addressTimeT) &&
    input.viewPreviewing !== false
  ) {
    return true;
  }
  return false;
}

export function matchWaterHouseSite(
  ctrl: RingRepairsController,
  env: WaterHouseEligibilityEnv,
): WaterHouseSiteMatch | null {
  if (!isWaterHouseEligibleEnv(env)) return null;
  if (!WATER_HOUSE_PRIMARY_RING_KEYS.includes(ctrl.key)) return null;
  if (
    ctrl.spec.terrainVersion !== 2 ||
    ctrl.spec.ringClass !== 'small' ||
    ctrl.spec.condition !== 'failing'
  ) {
    return null;
  }
  const matches = ctrl.details.filter((d) => d.fault.id === WATER_HOUSE_FAULT_ID);
  const detail = matches[0];
  if (
    matches.length !== 1 ||
    !detail ||
    detail.scale !== 'solo' ||
    detail.fault.kind !== 'light-segment' ||
    detail.fault.span.segmentIndex !== 8
  ) {
    return null;
  }
  const pos = detail.fault.site.pos;
  if (
    !(
      pos.ts0 === 272725 &&
      Math.abs(pos.s - 21.3333) < 0.01 &&
      Math.abs(pos.u + 214435.11) < 0.01 &&
      Math.abs(pos.h - 681.13) < 0.01
    )
  ) {
    return null;
  }

  const circ = ctrl.spec.circumferenceM;
  const doorAbsS = floorMod(absS(pos) + WATER_HOUSE_DOOR_OFFSET_S, circ);
  const doorPos = fromAbsS(doorAbsS, circ, pos.u, pos.h);
  const row = ctrl.snapshot().rows.find((r) => r.fault.id === detail.fault.id);
  return {
    ringKey: ctrl.key,
    faultId: detail.fault.id,
    sitePos: pos,
    doorPos,
    siteRadiusM: row?.state.siteRadiusM ?? DEFAULT_SITE_RADIUS_M,
    circumferenceM: circ,
  };
}

export function loadWaterHouseState(
  storage: RingRepairStorage | null,
  ringKey: string,
): WaterHousePersistedState {
  const empty: WaterHousePersistedState = { scanned: false, audioCued: false };
  if (!storage || !ringKey) return empty;
  try {
    const raw = storage.getItem(waterHouseStorageKey(ringKey));
    if (!raw) return empty;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
    const rec = parsed as Record<string, unknown>;
    return {
      scanned: Object.hasOwn(rec, 'scanned') && rec.scanned === true,
      audioCued: Object.hasOwn(rec, 'audioCued') && rec.audioCued === true,
    };
  } catch {
    return empty;
  }
}

export function saveWaterHouseState(
  storage: RingRepairStorage | null,
  ringKey: string,
  state: WaterHousePersistedState,
): void {
  if (!storage || !ringKey) return;
  try {
    storage.setItem(
      waterHouseStorageKey(ringKey),
      JSON.stringify({ scanned: state.scanned, audioCued: state.audioCued }),
    );
  } catch {
    // Denied/private/full storage must never block water-house gameplay.
  }
}

function describeRelativeDirection(
  deltaToTargetS: number,
  deltaToTargetU: number,
  lookYawRad: number,
): string {
  const dist = Math.hypot(deltaToTargetS, deltaToTargetU);
  if (!Number.isFinite(dist) || dist < 1.5) return 'here at the doorway';
  if (!Number.isFinite(lookYawRad)) return 'along the valley channel';
  const fwdS = Math.cos(lookYawRad);
  const fwdU = Math.sin(lookYawRad);
  const unitS = deltaToTargetS / dist;
  const unitU = deltaToTargetU / dist;
  const forwardDot = fwdS * unitS + fwdU * unitU;
  const rightDot = -fwdU * unitS + fwdS * unitU;
  if (forwardDot >= 0.7) return 'straight ahead';
  if (forwardDot <= -0.7) return 'behind you';
  if (Math.abs(rightDot) >= 0.45) {
    return rightDot > 0 ? 'to your right' : 'to your left';
  }
  return forwardDot >= 0 ? 'ahead' : 'behind you';
}

export function computeWaterHouseProximity(
  playerPos: RingPos,
  lookYawRad: number,
  site: WaterHouseSiteMatch,
): WaterHouseProximity {
  const ds = deltaPosS(playerPos, site.sitePos, site.circumferenceM);
  const du = playerPos.u - site.sitePos.u;
  const horizM = Math.hypot(ds, du);
  const dh = Math.abs(playerPos.h - site.sitePos.h);
  const doorDs = deltaPosS(playerPos, site.doorPos, site.circumferenceM);
  const doorHorizM = Math.hypot(doorDs, du);

  const inSiteRadius = checkSiteProximity(
    playerPos,
    site.sitePos,
    site.circumferenceM,
    site.siteRadiusM,
  ).inside;
  const insideWalls =
    Math.abs(ds) < WATER_HOUSE_HALF_WALL_S && Math.abs(du) < WATER_HOUSE_HALF_WALL_U && dh <= 6;
  // Exterior doorway apron sits outside the stone enclosure walls and inside the repair radius.
  const atDoorThreshold = inSiteRadius && !insideWalls && doorHorizM <= WATER_HOUSE_DOOR_CLOSE_M;

  return {
    horizM,
    dh,
    doorHorizM,
    inSiteRadius,
    atDoorThreshold,
    insideWalls,
    distanceLabel: formatDistanceM(horizM),
    doorDistanceLabel: formatDistanceM(doorHorizM),
    directionLabel: describeRelativeDirection(doorDs, site.doorPos.u - playerPos.u, lookYawRad),
  };
}

export interface WaterHouseEncounter {
  readonly site: WaterHouseSiteMatch;
  readonly restoredCompleted: boolean;
  snapshot(
    ctrlSnap: RingRepairsSnapshotView,
    playerPos: RingPos,
    lookYawRad: number,
    previewBlocked: boolean,
    sharedView?: WaterHouseSharedViewState,
  ): WaterHouseSnapshot;
  scan(
    ctrlSnap: RingRepairsSnapshotView,
    playerPos: RingPos,
    lookYawRad: number,
    previewBlocked: boolean,
    sharedView?: WaterHouseSharedViewState,
  ): WaterHouseSnapshot;
  noteWorkOutcome(outcome: RepairWorkOutcome, previewBlocked: boolean): string;
  noteSharedSyncOutcome(
    outcome: {
      ok: boolean;
      message: string;
      workDone: number;
      workNeeded: number;
      completed: boolean;
    },
    previewBlocked: boolean,
  ): string;
  noteInsideWallsBlocked(): string;
  noteReadOnlyBlocked(): string;
  handleCompletion(): { readonly fireAudioCue: boolean; readonly announcement: string };
  consumePendingStatus(): string | null;
}

export function createWaterHouseEncounter(
  site: WaterHouseSiteMatch,
  initialCompleted: boolean,
  storage: RingRepairStorage | null,
): WaterHouseEncounter {
  let persisted = loadWaterHouseState(storage, site.ringKey);
  if (initialCompleted && !persisted.audioCued) {
    persisted = { ...persisted, audioCued: true };
    saveWaterHouseState(storage, site.ringKey, persisted);
  }
  let visitedApproach = false;
  let visitedThreshold = false;
  let justCompleted = false;
  let leftAfterCompletion = false;
  let completionNotified = initialCompleted;
  let pendingStatus: string | null = null;
  let lastAnnouncement: string | null = null;

  const persist = () => saveWaterHouseState(storage, site.ringKey, persisted);

  const buildScanSummary = (completed: boolean): string => {
    if (completed) {
      return `Inlet shutter open on west chute; spring water runs through the collecting race and ${WATER_HOUSE_SEGMENT_TITLE} is online.`;
    }
    return `Dry valley channel meets stone Water House: west (-u) inlet shutter is jammed shut. Completing ${WATER_HOUSE_SEGMENT_TITLE} (Isolate bus -> Replace emitter -> Rebalance rail -> Restore power) unlatches the shutter to fill the race and light segment #9. Approach east (+s) doorway within ${site.siteRadiusM} m.`;
  };

  const evaluate = (
    ctrlSnap: RingRepairsSnapshotView,
    playerPos: RingPos,
    lookYawRad: number,
    previewBlocked: boolean,
    sharedView?: WaterHouseSharedViewState,
  ): WaterHouseSnapshot => {
    const sharedMode = sharedView?.sharedMode === true;
    const readOnly = sharedView?.readOnly === true;
    const workInFlight = sharedView?.workInFlight === true;
    const row = ctrlSnap.rows.find((r) => r.fault.id === site.faultId);
    const completed = row?.completed === true;
    const stepsTotal = row
      ? Math.max(1, Math.ceil(row.workNeeded / Math.max(1, row.workPerStep)))
      : 4;
    const stepsRemaining = row?.state.stepsRemaining ?? (completed ? 0 : stepsTotal);
    const stepsDone = completed ? stepsTotal : Math.max(0, stepsTotal - stepsRemaining);
    const cooldownLeftS = row?.cooldownLeftS ?? 0;
    const nextStepLabel = row?.stepLabel ?? 'Restore power';

    const prox = computeWaterHouseProximity(playerPos, lookYawRad, site);
    if (prox.horizM <= WATER_HOUSE_APPROACH_RADIUS_M) visitedApproach = true;
    if (prox.inSiteRadius) visitedThreshold = true;
    if (justCompleted && !prox.inSiteRadius) {
      leftAfterCompletion = true;
    }

    let phase: WaterHousePhase;
    if (completed) {
      if (justCompleted && !leftAfterCompletion) {
        phase = 'repaired';
      } else {
        phase = 'revisiting';
      }
    } else if (prox.inSiteRadius) {
      phase = 'threshold';
    } else if (visitedThreshold || stepsDone > 0) {
      phase = 'paused-away';
    } else if (prox.horizM <= WATER_HOUSE_APPROACH_RADIUS_M) {
      phase = 'approaching';
    } else if (prox.horizM <= WATER_HOUSE_PATH_MAX_M || visitedApproach || persisted.scanned) {
      phase = 'distant';
    } else {
      phase = 'hidden';
    }

    const visible = phase !== 'hidden';
    let heading = `${WATER_HOUSE_SITE_TITLE} · ${WATER_HOUSE_SEGMENT_TITLE}`;
    let subtitle = `${prox.distanceLabel} ${prox.directionLabel}`;
    let statusMessage = '';

    switch (phase) {
      case 'hidden':
        statusMessage = '';
        break;
      case 'distant':
        subtitle = `Dry valley channel · ${prox.distanceLabel} ${prox.directionLabel}`;
        statusMessage = `Water House landmark ${prox.distanceLabel} ${prox.directionLabel} along the dry channel.`;
        break;
      case 'approaching':
        subtitle = `Doorway apron ${prox.doorDistanceLabel} ${prox.directionLabel} — dry west inlet chute`;
        statusMessage = `Approaching Water House (${prox.doorDistanceLabel} ${prox.directionLabel}).`;
        break;
      case 'paused-away':
        subtitle = `Paused (${stepsDone}/${stepsTotal} steps saved) · ${prox.doorDistanceLabel} ${prox.directionLabel}`;
        statusMessage = `Paused away from doorway (${stepsDone}/${stepsTotal} steps saved). Return within ${site.siteRadiusM} m to resume.`;
        break;
      case 'threshold':
        subtitle = prox.insideWalls
          ? `Step outside east (+s) doorway (${prox.doorDistanceLabel}) · blocked inlet shutter`
          : readOnly
            ? `Read-only visit (${stepsDone}/${stepsTotal}) · watching shared repairs`
            : `At doorway threshold (${stepsDone}/${stepsTotal}) · blocked inlet shutter`;
        statusMessage = previewBlocked
          ? 'Time preview active — return to live ring time before operating the water-house circuit.'
          : prox.insideWalls
            ? 'Step outside the east (+s) stone doorway threshold to work the water-house circuit.'
            : readOnly
              ? 'Read-only shared visit — watching repairs live (membership required to work circuit).'
              : cooldownLeftS > 0
                ? `Circuit resetting before ${nextStepLabel}.`
                : `At Water House doorway threshold. Next: ${nextStepLabel} (${stepsDone}/${stepsTotal}).`;
        break;
      case 'repaired':
        heading = `${WATER_HOUSE_SITE_TITLE} · Inlet Open`;
        subtitle = 'Shutter raised — spring water flowing in race';
        statusMessage = `Water House restored: inlet shutter raised, water running in race, ${WATER_HOUSE_SEGMENT_TITLE} lit.`;
        break;
      case 'revisiting':
        heading = `${WATER_HOUSE_SITE_TITLE} (Running) · ${WATER_HOUSE_SEGMENT_TITLE}`;
        subtitle =
          prox.horizM <= WATER_HOUSE_APPROACH_RADIUS_M
            ? `Inlet shutter open · water flowing in race (${prox.distanceLabel})`
            : `Running & open · ${prox.distanceLabel} ${prox.directionLabel}`;
        statusMessage = `Revisiting Water House: inlet shutter open and spring water flowing cleanly (${prox.distanceLabel} ${prox.directionLabel}).`;
        break;
    }

    // Doorway instructions change within the phase. Elsewhere, distance and
    // bearing change continuously and should not retrigger the live region.
    const announcement = phase === 'threshold' ? statusMessage : phase;
    if (lastAnnouncement !== announcement) {
      lastAnnouncement = announcement;
      pendingStatus = visible ? statusMessage : null;
    }

    const canWork =
      !completed &&
      prox.inSiteRadius &&
      !prox.insideWalls &&
      !previewBlocked &&
      !readOnly &&
      !workInFlight &&
      cooldownLeftS <= 0;
    const workActionLabel = completed
      ? 'Circuit restored'
      : previewBlocked
        ? 'Exit preview to repair'
        : prox.insideWalls
          ? 'Step outside doorway'
          : readOnly
            ? 'Read-only spectator'
            : workInFlight
              ? 'Syncing step...'
              : cooldownLeftS > 0
                ? `${nextStepLabel} (${Math.ceil(cooldownLeftS)}s)`
                : `${nextStepLabel} (${stepsDone}/${stepsTotal})`;

    return {
      visible,
      phase,
      ringKey: site.ringKey,
      faultId: site.faultId,
      heading,
      segmentTitle: WATER_HOUSE_SEGMENT_TITLE,
      subtitle,
      distanceLabel: prox.distanceLabel,
      directionLabel: prox.directionLabel,
      atDoorThreshold: prox.atDoorThreshold,
      inSiteRadius: prox.inSiteRadius,
      insideWalls: prox.insideWalls,
      previewBlocked,
      scanned: persisted.scanned,
      scanSummary: buildScanSummary(completed),
      completed,
      stepsDone,
      stepsTotal,
      nextStepLabel,
      cooldownLeftS,
      canWork,
      workActionLabel,
      showLookArch: completed,
      replayUrl: WATER_HOUSE_REPLAY_PATH,
      statusMessage,
      sharedMode,
      readOnly,
    };
  };

  return {
    site,
    restoredCompleted: initialCompleted,
    snapshot: evaluate,
    scan(ctrlSnap, playerPos, lookYawRad, previewBlocked, sharedView) {
      persisted = { ...persisted, scanned: true };
      persist();
      const snap = evaluate(ctrlSnap, playerPos, lookYawRad, previewBlocked, sharedView);
      pendingStatus = snap.scanSummary;
      return snap;
    },
    noteWorkOutcome(outcome, previewBlocked) {
      if (previewBlocked) {
        pendingStatus =
          'Time preview active — return to live ring time before working the water-house circuit.';
        return pendingStatus;
      }
      if (!outcome.ok) {
        if (outcome.reason === 'too-far') {
          pendingStatus = `Move to the Water House doorway threshold within ${site.siteRadiusM} m to work this circuit.`;
        } else if (outcome.reason === 'cooldown') {
          pendingStatus = `Wait ${Math.ceil(outcome.cooldownLeftS ?? 1)}s for circuit stabilization.`;
        } else {
          pendingStatus = 'Circuit step unavailable right now.';
        }
        return pendingStatus;
      }
      pendingStatus = outcome.completed
        ? `Water House circuit restored — inlet shutter opening and ${WATER_HOUSE_SEGMENT_TITLE} online.`
        : `Step complete (${Math.round(outcome.workDone)}/${Math.round(outcome.workNeeded)} work).`;
      return pendingStatus;
    },
    noteSharedSyncOutcome(outcome, previewBlocked) {
      if (previewBlocked) {
        pendingStatus =
          'Time preview active — return to live ring time before working the water-house circuit.';
        return pendingStatus;
      }
      if (!outcome.ok) {
        pendingStatus = outcome.message;
        return pendingStatus;
      }
      pendingStatus = outcome.completed
        ? `Water House circuit restored — inlet shutter opening and ${WATER_HOUSE_SEGMENT_TITLE} online.`
        : `Step complete (${Math.round(outcome.workDone)}/${Math.round(outcome.workNeeded)} work).`;
      return pendingStatus;
    },
    noteInsideWallsBlocked() {
      pendingStatus =
        'Step outside the east (+s) stone doorway threshold to work the water-house circuit.';
      return pendingStatus;
    },
    noteReadOnlyBlocked() {
      pendingStatus = 'Read-only shared visit — repair membership required to submit steps.';
      return pendingStatus;
    },
    handleCompletion() {
      if (completionNotified) {
        return {
          fireAudioCue: false,
          announcement: `${WATER_HOUSE_SITE_TITLE} already restored.`,
        };
      }
      completionNotified = true;
      justCompleted = true;
      const fireAudioCue = !persisted.audioCued;
      if (fireAudioCue) {
        persisted = { ...persisted, audioCued: true };
        persist();
      }
      const announcement = `Water House restored — inlet shutter open, spring water flowing, ${WATER_HOUSE_SEGMENT_TITLE} lit.`;
      pendingStatus = announcement;
      return { fireAudioCue, announcement };
    },
    consumePendingStatus() {
      const msg = pendingStatus;
      pendingStatus = null;
      return msg;
    },
  };
}
