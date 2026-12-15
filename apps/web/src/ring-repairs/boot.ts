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

export { RING_REPAIRS_STYLE_ID };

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
  let clearSite: (() => void) | undefined;

  // #6497 primary solo fixture only. Never infer a repair from the combined sky mask.
  const bindSite = (ctrl: RingRepairsController) => {
    if (
      !app.flags.includes('water-house') ||
      !app.flags.includes('hero-landmarks') ||
      !app.flags.includes('ring-repairs') ||
      app.address.shared ||
      app.flags.includes('shared-worlds') ||
      // Default web atmosphere and the offline #6497 fixture have separate saves (#6658).
      (ctrl.key !== '1-dev:d1257431e23b586d:31e89f3b6ec5d7af' &&
        ctrl.key !== '1-dev:d1257431e23b586d:4905dbdbb0bf4874') ||
      ctrl.spec.terrainVersion !== 2 ||
      ctrl.spec.ringClass !== 'small' ||
      ctrl.spec.condition !== 'failing'
    )
      return;
    const matches = ctrl.details.filter((d) => d.fault.id === 'ls-8');
    const detail = matches[0];
    if (
      matches.length !== 1 ||
      !detail ||
      detail.scale !== 'solo' ||
      detail.fault.kind !== 'light-segment' ||
      detail.fault.span.segmentIndex !== 8
    )
      return;
    const {
      id: faultId,
      site: { pos },
    } = detail.fault;
    if (
      !(
        pos.ts0 === 272725 &&
        Math.abs(pos.s - 21.3333) < 0.01 &&
        Math.abs(pos.u + 214435.11) < 0.01 &&
        Math.abs(pos.h - 681.13) < 0.01
      )
    )
      return;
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
    return sync;
  };
  let offComplete: (() => void) | undefined;
  let simArtificialMask = 0;

  let curPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let curLook: [number, number] = [0, 0];
  let curTimeS = 0;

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
      if (Number.isFinite(snap.timeS) && snap.timeS >= 0) curTimeS = snap.timeS;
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

  const ui = mountRingRepairsUi(doc, {
    onWorkStep(faultId) {
      if (stopped || !controller) return;
      syncCurrentView();
      const outcome = controller.performWorkStep(faultId, curPos, curTimeS);
      if (outcome.ok) {
        const label = outcome.completed
          ? 'Fault repair complete!'
          : `${Math.round(outcome.workDone)}/${Math.round(outcome.workNeeded)} work completed.`;
        ui.say(label);
        obs.event('ring-repairs.step', {
          faultId,
          ok: true,
          completed: outcome.completed,
        });
      } else {
        ui.say(repairReasonText(outcome.reason, outcome.cooldownLeftS));
        obs.event('ring-repairs.step', {
          faultId,
          ok: false,
          reason: outcome.reason ?? 'unknown',
        });
      }
      refresh();
    },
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
    ui.update(controller.snapshot(curPos, curTimeS));
  };

  const useRing = (nextSpec: RingSpec | undefined): void => {
    clearSite?.();
    clearSite = undefined;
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
    const syncSite = bindSite(nextCtrl);

    offComplete = nextCtrl.onComplete((notice) => {
      if (stopped) return;
      for (const segmentIndex of notice.segmentIndices) {
        app.sim?.send({
          v: PROTOCOL_VERSION,
          type: 'repairArtificialSegment',
          segmentIndex,
        });
      }
      if (notice.fault.id === 'ls-8') syncSite?.();
      emitArtificialMask(notice.artificialMask);
      const title = formatFaultTitle(notice.fault);
      ui.showCompletion(notice.fault.id, title);
      ui.say(`Repaired ${title} — overhead sky segment lit.`);
      nudgeCameraToArch(notice.fault.id);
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
    if (typeof m.timeS === 'number' && Number.isFinite(m.timeS) && m.timeS >= 0) {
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
    if (typeof next.timeS === 'number' && Number.isFinite(next.timeS) && next.timeS >= 0) {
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
      ui.destroy();
    },
  };
}
