// Shared-mode `RingRepairsController` view adapter backed by an authoritative `RingRepairLog` (`#6768`).
import {
  absS,
  floorMod,
  type LightSample,
  type RingFaultId,
  type RingKey,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { lightAtWithFaultsInto } from '@arcward/light';
import { checkSiteProximity, type RepairWorkOutcome, type RingRepairLog } from '@arcward/sim';
import type { RingFaultDetail, RingFaultScale } from '@arcward/worldgen';
import {
  type FaultRowView,
  formatDistanceM,
  formatFaultKindLabel,
  formatFaultTitle,
  formatStepActionLabel,
  type RepairCompletionNotice,
  type RingRepairsController,
  type RingRepairsSnapshotView,
  type SiteWorkPromptView,
} from './model.ts';

const SCALE_LABELS: Readonly<Record<RingFaultScale, string>> = {
  solo: 'Solo',
  party: 'Party',
  community: 'Community',
};

export function isValidSharedRingPos(pos: unknown): pos is RingPos {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return false;
  const p = pos as RingPos;
  return (
    typeof p.ts0 === 'number' &&
    Number.isSafeInteger(p.ts0) &&
    typeof p.s === 'number' &&
    Number.isFinite(p.s) &&
    typeof p.u === 'number' &&
    Number.isFinite(p.u) &&
    typeof p.h === 'number' &&
    Number.isFinite(p.h)
  );
}

export function createSharedControllerView(
  spec: RingSpec,
  key: RingKey,
  details: readonly RingFaultDetail[],
  detailById: ReadonlyMap<RingFaultId, RingFaultDetail>,
  log: RingRepairLog,
  listeners: Set<(notice: RepairCompletionNotice) => void>,
): RingRepairsController {
  let lastPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let lastTimeS = 0;

  const snapshot = (pos = lastPos, nowS = lastTimeS): RingRepairsSnapshotView => {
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
      const prox = isValidSharedRingPos(pos)
        ? checkSiteProximity(pos, st.fault.site.pos, spec.circumferenceM, st.siteRadiusM)
        : { inside: false, distanceM: Number.POSITIVE_INFINITY };
      const title = formatFaultTitle(st.fault);
      const scaleLabel = SCALE_LABELS[detail.scale];
      const stepLabel = st.currentStep ? formatStepActionLabel(st.currentStep) : null;
      if (st.completed) repairedCount += 1;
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
        stepDurationS: 0,
        cooldownLeftS: 0,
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
          cooldownLeftS: 0,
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
  };

  return {
    spec,
    key,
    details,
    hasFaults: details.length > 0,
    updateView(pos, nowS) {
      if (isValidSharedRingPos(pos)) lastPos = pos;
      if (typeof nowS === 'number' && Number.isFinite(nowS) && nowS >= 0) lastTimeS = nowS;
    },
    snapshot,
    performWorkStep(faultId): RepairWorkOutcome {
      // Shared mode never simulates unconfirmed local mutations synchronously.
      const st = log.repairState(faultId);
      return {
        ok: false,
        reason: 'invalid-time',
        faultId,
        workAdded: 0,
        workDone: st?.workDone ?? 0,
        workNeeded: st?.workNeeded ?? 0,
        completed: st?.completed ?? false,
      };
    },
    artificialMask: () => log.artificialRepairedMask(),
    lightFaultOptions: () => log.lightFaultOptions(),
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
      listeners.clear();
    },
  };
}
