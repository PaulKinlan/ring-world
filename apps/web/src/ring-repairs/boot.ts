// `?flags=ring-repairs` runtime wiring (`web-ring-repairs`, #4938, design 55):
// - Builds `RingRepairsController` for active `app.spec` & handles ring switches cleanly.
// - Sends repaired artificial segment bitmask to `@arcward/render` (`setArtificialRepairs`) and
//   `@arcward/sim` (`repairArtificialSegment`), nudges camera smoothly toward the overhead arch on
//   completion (`followPath`, reduced-motion safe), and mounts the Faults page into Atlas cleanly.
import { PROTOCOL_VERSION, type RingFaultId, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RingContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import {
  computeOverheadArchLook,
  createRingRepairsController,
  formatFaultTitle,
  type RingRepairStorage,
  type RingRepairsController,
  repairReasonText,
  repairSegmentIndices,
} from './model.ts';
import { mountRingRepairsUi, RING_REPAIRS_STYLE_ID } from './ui.ts';
import {
  computeWaterHouseProximity,
  createWaterHouseEncounter,
  isWaterHousePreviewClock,
  matchWaterHouseSite,
  WATER_HOUSE_SITE_TITLE,
  type WaterHouseEncounter,
} from './water-house.ts';
import { createWaterHouseAudioBridge, type WaterHouseAudioBridge } from './water-house-audio.ts';
import { mountWaterHouseUi, WATER_HOUSE_STYLE_ID, type WaterHouseUi } from './water-house-ui.ts';

export { RING_REPAIRS_STYLE_ID, WATER_HOUSE_STYLE_ID };

const REFRESH_MS = 400;
const ARCH_NUDGE_DURATION_S = 0.85;

export interface AttachRingRepairsOptions {
  readonly storage?: RingRepairStorage | null;
  readonly contextFor?: (spec: RingSpec) => RingContext;
  readonly doc?: Document;
}

export interface RingRepairsHandle {
  refresh(): void;
  stop(): void;
}

function defaultStorageOrNull(): RingRepairStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function prefersReducedMotion(doc: Document): boolean {
  try {
    return Boolean(doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  } catch {
    return false;
  }
}

export function attachRingRepairs(
  app: App,
  options: AttachRingRepairsOptions = {},
): RingRepairsHandle {
  const doc = options.doc ?? document;
  const storage = options.storage === undefined ? defaultStorageOrNull() : options.storage;
  let stopped = false;
  let controller: RingRepairsController | null = null;
  let waterHouse: WaterHouseEncounter | null = null;
  let whUi: WaterHouseUi | null = null;
  let whAudio: WaterHouseAudioBridge | null = null;
  let clearSite: (() => void) | undefined;

  const currentPathname = (): string | null => {
    try {
      return doc.defaultView?.location?.pathname ?? null;
    } catch {
      return null;
    }
  };

  // #6497 primary solo fixture only. Never infer a repair from the combined sky mask.
  const bindSite = (ctrl: RingRepairsController) => {
    const matched = matchWaterHouseSite(ctrl, {
      flags: app.flags,
      shared: app.address.shared,
      pathname: currentPathname(),
    });
    if (!matched) return;
    const { faultId, sitePos: pos } = matched;
    const base = { v: PROTOCOL_VERSION, type: 'setWaterHouseSite', ringKey: ctrl.key } as const;
    let sent: boolean | undefined;
    const sync = () => {
      const row = ctrl.snapshot().rows.find((r) => r.fault.id === faultId);
      if (!row || row.completed === sent) return;
      sent = row.completed;
      app.render?.send({ ...base, site: { faultId, pos, completed: sent } });
    };
    clearSite = () => {
      if (sent !== undefined) app.render?.send({ ...base, site: null });
    };
    sync();
    return { matched, sync };
  };
  let offComplete: (() => void) | undefined;
  let simArtificialMask = 0;

  let curPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let curLook: [number, number] = [0, 0];
  let curTimeS = 0;
  let viewPreviewing: boolean | undefined;

  const isPreviewBlocked = (): boolean =>
    isWaterHousePreviewClock({
      ringRealTime: app.ringRealTime,
      addressTimeT: app.address.t,
      viewPreviewing,
    });

  const syncCurrentView = (): void => {
    const live = app.readLiveView?.();
    if (live?.pos) {
      curPos = live.pos;
      curLook = [live.look[0], live.look[1]];
    }
    const snap = app.readCurrentView?.();
    if (snap?.pos) {
      curPos = snap.pos;
      curLook = [snap.look[0], snap.look[1]];
      if (!isPreviewBlocked() && Number.isFinite(snap.timeS) && snap.timeS >= 0) {
        curTimeS = snap.timeS;
      }
    }
  };

  const emitArtificialMask = (mask: number): void => {
    const combined = (mask | simArtificialMask) >>> 0;
    app.render?.send({
      v: PROTOCOL_VERSION,
      type: 'setArtificialRepairs',
      repairedMask: combined,
    });
  };

  const nudgeCameraToArch = (faultId: RingFaultId): void => {
    if (stopped || !controller) return;
    const detail = controller.details.find((d) => d.fault.id === faultId);
    if (!detail) return;
    syncCurrentView();
    const targetLook = computeOverheadArchLook(controller.spec, curPos, curLook, detail.fault);
    const keyframes = prefersReducedMotion(doc)
      ? [{ atS: 0, pos: { ...curPos }, look: targetLook }]
      : [
          { atS: 0, pos: { ...curPos }, look: [curLook[0], curLook[1]] as [number, number] },
          { atS: ARCH_NUDGE_DURATION_S, pos: { ...curPos }, look: targetLook },
        ];
    app.sim?.send({ v: PROTOCOL_VERSION, type: 'followPath', keyframes });
  };

  const handleWorkStep = (faultId: RingFaultId): void => {
    if (stopped || !controller) return;
    syncCurrentView();
    const encounter = waterHouse?.site.faultId === faultId ? waterHouse : null;
    const previewBlocked = isPreviewBlocked();
    if (encounter && previewBlocked) {
      encounter.noteWorkOutcome(
        {
          faultId,
          ok: false,
          reason: 'invalid-time',
          workAdded: 0,
          workDone: 0,
          workNeeded: 15,
          completed: false,
        },
        true,
      );
      obs.event('ring-repairs.step', {
        faultId,
        ok: false,
        reason: 'preview-clock',
      });
      refresh();
      return;
    }
    if (encounter && computeWaterHouseProximity(curPos, curLook[0], encounter.site).insideWalls) {
      encounter.noteInsideWallsBlocked();
      obs.event('ring-repairs.step', {
        faultId,
        ok: false,
        reason: 'inside-walls',
      });
      refresh();
      return;
    }
    const outcome = controller.performWorkStep(faultId, curPos, curTimeS);
    // Refresh announces completion after the controller callback. Only one live region owns each step.
    if (encounter && !outcome.completed) encounter.noteWorkOutcome(outcome, false);
    if (outcome.ok) {
      const label = outcome.completed
        ? 'Fault repair complete!'
        : `${Math.round(outcome.workDone)}/${Math.round(outcome.workNeeded)} work completed.`;
      if (!encounter) ui.say(label);
      obs.event('ring-repairs.step', {
        faultId,
        ok: true,
        completed: outcome.completed,
      });
    } else {
      if (!encounter) ui.say(repairReasonText(outcome.reason, outcome.cooldownLeftS));
      obs.event('ring-repairs.step', {
        faultId,
        ok: false,
        reason: outcome.reason ?? 'unknown',
      });
    }
    refresh();
  };

  const ensureWaterHouseUi = (): WaterHouseUi => {
    if (whUi) return whUi;
    whUi = mountWaterHouseUi(doc, {
      onScan() {
        if (stopped || !controller || !waterHouse) return;
        syncCurrentView();
        const ctrlSnap = controller.snapshot(curPos, curTimeS);
        const snap = waterHouse.scan(ctrlSnap, curPos, curLook[0], isPreviewBlocked());
        whUi?.update(snap);
        const msg = waterHouse.consumePendingStatus();
        if (msg) whUi?.say(msg);
        obs.event('water-house.scan', { faultId: waterHouse.site.faultId, phase: snap.phase });
      },
      onWork() {
        if (!waterHouse) return;
        handleWorkStep(waterHouse.site.faultId);
      },
      onWaypoint() {
        if (stopped || !waterHouse) return;
        app.sim?.send({
          v: PROTOCOL_VERSION,
          type: 'setWaypoint',
          pos: { ...waterHouse.site.doorPos },
          label: WATER_HOUSE_SITE_TITLE,
        });
        whUi?.say(`Course set to ${WATER_HOUSE_SITE_TITLE} doorway threshold.`);
        obs.event('water-house.waypoint', { faultId: waterHouse.site.faultId });
      },
      onLookArch() {
        if (!waterHouse) return;
        nudgeCameraToArch(waterHouse.site.faultId);
      },
    });
    return whUi;
  };

  const ui = mountRingRepairsUi(doc, {
    onWorkStep: handleWorkStep,
    onWaypoint(faultId) {
      if (stopped || !controller) return;
      const row = controller.snapshot(curPos, curTimeS).rows.find((r) => r.fault.id === faultId);
      if (!row) return;
      app.sim?.send({
        v: PROTOCOL_VERSION,
        type: 'setWaypoint',
        pos: { ...row.fault.site.pos },
        label: row.title,
      });
      ui.say(`Waypoint set: ${row.title}`);
      obs.event('ring-repairs.waypoint', { faultId });
    },
    onLookArch(faultId) {
      nudgeCameraToArch(faultId);
    },
  });

  const refresh = (): void => {
    if (stopped || !controller) return;
    syncCurrentView();
    const ctrlSnap = controller.snapshot(curPos, curTimeS);
    // Keep all Atlas rows, but let the encounter own the nearby work prompt.
    ui.update(
      waterHouse && ctrlSnap.sitePrompt?.faultId === waterHouse.site.faultId
        ? { ...ctrlSnap, sitePrompt: null }
        : ctrlSnap,
    );
    if (waterHouse) {
      const mountedWhUi = ensureWaterHouseUi();
      mountedWhUi.update(waterHouse.snapshot(ctrlSnap, curPos, curLook[0], isPreviewBlocked()));
      const pending = waterHouse.consumePendingStatus();
      if (pending) mountedWhUi.say(pending);
    } else {
      whUi?.update(null);
    }
  };

  const useRing = (nextSpec: RingSpec | undefined): void => {
    clearSite?.();
    clearSite = undefined;
    waterHouse = null;
    whUi?.update(null);
    whAudio?.dispose();
    whAudio = null;
    offComplete?.();
    offComplete = undefined;
    controller?.destroy();
    controller = null;
    simArtificialMask = 0;

    if (!nextSpec) return;
    const nextCtrl = createRingRepairsController(nextSpec, {
      storage,
      ...(options.contextFor ? { contextFor: options.contextFor } : {}),
    });
    controller = nextCtrl;
    const bound = bindSite(nextCtrl);
    if (bound) {
      const initRow = nextCtrl.snapshot().rows.find((r) => r.fault.id === bound.matched.faultId);
      waterHouse = createWaterHouseEncounter(bound.matched, initRow?.completed === true, storage);
      whAudio = createWaterHouseAudioBridge(doc);
      ensureWaterHouseUi();
    }

    offComplete = nextCtrl.onComplete((notice) => {
      if (stopped) return;
      for (const segmentIndex of notice.segmentIndices) {
        app.sim?.send({
          v: PROTOCOL_VERSION,
          type: 'repairArtificialSegment',
          segmentIndex,
        });
      }
      if (bound && notice.fault.id === bound.matched.faultId) bound.sync();
      emitArtificialMask(notice.artificialMask);
      if (waterHouse && notice.fault.id === waterHouse.site.faultId) {
        const { fireAudioCue } = waterHouse.handleCompletion();
        if (fireAudioCue) whAudio?.playCompletionCue();
      } else {
        const title = formatFaultTitle(notice.fault);
        ui.showCompletion(notice.fault.id, title);
        ui.say(`Repaired ${title} — overhead sky segment lit.`);
        nudgeCameraToArch(notice.fault.id);
      }
    });

    const restoredMask = nextCtrl.artificialMask();
    if (restoredMask !== 0) {
      emitArtificialMask(restoredMask);
      for (const detail of nextCtrl.details) {
        const st = nextCtrl.snapshot().rows.find((r) => r.fault.id === detail.fault.id);
        if (st?.completed) {
          for (const seg of repairSegmentIndices(detail.fault)) {
            app.sim?.send({
              v: PROTOCOL_VERSION,
              type: 'repairArtificialSegment',
              segmentIndex: seg,
            });
          }
        }
      }
    }
    refresh();
  };

  const offView = app.sim?.on('view', (m) => {
    if (stopped || !m?.pos) return;
    curPos = m.pos;
    if (Array.isArray(m.look) && m.look.length >= 2) {
      curLook = [m.look[0], m.look[1]];
    }
    if (typeof m.previewing === 'boolean') {
      viewPreviewing = m.previewing;
    }
    if (
      !isPreviewBlocked() &&
      typeof m.timeS === 'number' &&
      Number.isFinite(m.timeS) &&
      m.timeS >= 0
    ) {
      curTimeS = m.timeS;
    }
    controller?.updateView(curPos, curTimeS);
    refresh();
  });

  const offSimArtificial = app.sim?.on('artificialRepairs', (m) => {
    if (stopped || typeof m?.repairedMask !== 'number') return;
    simArtificialMask = m.repairedMask >>> 0;
    if (controller) emitArtificialMask(controller.artificialMask());
  });

  const offRing = app.onRingChange?.((next) => {
    if (stopped) return;
    viewPreviewing = undefined;
    if (
      !isPreviewBlocked() &&
      typeof next.timeS === 'number' &&
      Number.isFinite(next.timeS) &&
      next.timeS >= 0
    ) {
      curTimeS = next.timeS;
    }
    if (next.spawn) curPos = { ...next.spawn };
    useRing(next.spec);
  });

  syncCurrentView();
  useRing(app.spec);

  const timer = setInterval(refresh, REFRESH_MS);

  return {
    refresh,
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      clearSite?.();
      clearSite = undefined;
      offView?.();
      offSimArtificial?.();
      offRing?.();
      offComplete?.();
      controller?.destroy();
      controller = null;
      waterHouse = null;
      whAudio?.dispose();
      whAudio = null;
      whUi?.destroy();
      whUi = null;
      ui.destroy();
    },
  };
}
