// `?flags=pump-basin` runtime wiring (`#5988`):
// Connects local compact persistence (`arcward.pump-basin.v1:`), Sim Worker authoritative
// water/ground (`__arcwardPumpBasinSimPort`), Render Worker bounded tile patching
// (`__arcwardPumpBasinPort`), ridge overlook teleport, and accessible UI without touching `@arcward/core`.
import { PROTOCOL_VERSION, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  createPumpBasinController,
  PUMP_BASIN_FLAG,
  type PumpBasinController,
  type PumpBasinSnapshot,
  type PumpBasinView,
  parsePumpBasinSnapshot,
} from '@arcward/sim';
import type { App } from '../app.ts';
import {
  buildBoundedBaseTilesForBasin,
  buildPatchedTilesForFill,
  type PumpBasinBaseTilePack,
  resolveBaseWorldgenForBasin,
} from './tiles.ts';
import {
  type PumpBasinRenderPortPayload,
  type PumpBasinSimPortPayload,
  type PumpBasinSimStateMessage,
  type PumpBasinStorage,
  storageKeyForPumpBasin,
} from './types.ts';
import { mountPumpBasinUi } from './ui.ts';

const POLL_MS = 450;
const FILL_SYNC_EPSILON = 0.02;

interface AttachPumpBasinOptions {
  readonly storage?: PumpBasinStorage | null;
  readonly doc?: Document;
  readonly simPort?: MessagePort | null;
  readonly renderPort?: MessagePort | null;
}

export interface PumpBasinHandle {
  refresh(): void;
  stop(): void;
}

function defaultStorageOrNull(): PumpBasinStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function loadSavedSnapshot(storage: PumpBasinStorage | null, rk: string): PumpBasinSnapshot | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(storageKeyForPumpBasin(rk));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return parsePumpBasinSnapshot(parsed, rk);
  } catch {
    return null;
  }
}

function saveSnapshotSafe(
  storage: PumpBasinStorage | null,
  rk: string,
  snap: PumpBasinSnapshot | null,
): void {
  if (!storage) return;
  try {
    const k = storageKeyForPumpBasin(rk);
    if (!snap) {
      storage.removeItem(k);
      return;
    }
    storage.setItem(k, JSON.stringify(snap));
  } catch {
    // Ignore quota or sandboxed storage errors safely.
  }
}

function safeRingKey(spec: RingSpec): string {
  try {
    return ringKey(spec);
  } catch {
    return spec.name || 'invalid-ring';
  }
}

function shouldPushFillPatch(prevFill: number, nextFill: number): boolean {
  if (prevFill < 0) return true;
  if (prevFill === 0 && nextFill > 0) return true;
  if (prevFill < 1 && nextFill >= 1) return true;
  return Math.abs(nextFill - prevFill) >= FILL_SYNC_EPSILON;
}

export function attachPumpBasin(app: App, options: AttachPumpBasinOptions = {}): PumpBasinHandle {
  const doc = options.doc ?? document;
  const storage = options.storage === undefined ? defaultStorageOrNull() : options.storage;
  let stopped = false;

  let curSpec: RingSpec | undefined = app.spec;
  let curPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let curTimeS = 0;

  let localCtrl: PumpBasinController | null = null;
  let tilePack: PumpBasinBaseTilePack | null = null;
  let lastSyncedFill = -1;
  let lastSyncedRk = '';
  let lastView: PumpBasinView | null = null;
  let lastUiSyncTimeS = Number.NEGATIVE_INFINITY;

  let simPort: MessagePort | null = options.simPort ?? null;
  let renderPort: MessagePort | null = options.renderPort ?? null;

  const postSim = (msg: PumpBasinSimPortPayload): void => {
    try {
      simPort?.postMessage(msg);
    } catch {
      // Ignore closed/stubbed sim ports cleanly.
    }
  };

  const postRender = (msg: PumpBasinRenderPortPayload): void => {
    try {
      renderPort?.postMessage(msg);
    } catch {
      // Ignore closed/stubbed render ports cleanly.
    }
  };

  const pushRenderTiles = (fillProgress: number, force = false): void => {
    if (!curSpec || !localCtrl || !tilePack || !localCtrl.site.supported) return;
    const rk = localCtrl.ringKey;
    if (!force && rk === lastSyncedRk && !shouldPushFillPatch(lastSyncedFill, fillProgress)) {
      return;
    }
    const tiles = buildPatchedTilesForFill(
      curSpec,
      localCtrl.site,
      localCtrl.ground,
      tilePack,
      fillProgress,
    );
    lastSyncedFill = fillProgress;
    lastSyncedRk = rk;
    if (tiles.length > 0) {
      postRender({ type: 'syncTiles', ringKey: rk, tiles });
    }
  };

  const ui = mountPumpBasinUi(doc, {
    onWorkStep() {
      if (stopped || !localCtrl) return;
      if (simPort) {
        postSim({ type: 'performStep' });
      } else {
        const res = localCtrl.performWorkStep(curPos, curTimeS);
        if (res.ok) {
          saveSnapshotSafe(storage, localCtrl.ringKey, localCtrl.exportSnapshot());
          ui.say(
            res.completed
              ? 'Pump running — watch the channel.'
              : `${res.workDone}/${res.workNeeded}`,
          );
        } else {
          ui.say(`Cannot repair (${res.reason ?? 'blocked'})`);
        }
        refresh();
      }
    },
    onOverlook() {
      if (stopped || !localCtrl?.site.supported) return;
      const { ridgeCamPos, ridgeCamLook } = localCtrl.site;
      app.sim?.send({
        v: PROTOCOL_VERSION,
        type: 'teleport',
        pos: { ...ridgeCamPos },
        look: [ridgeCamLook[0], ridgeCamLook[1]],
      });
      ui.say('Moved to ridge overlook.');
      obs.event('pump-basin.overlook', { ringKey: localCtrl.ringKey });
    },
    onWaypoint() {
      if (stopped || !localCtrl?.site.supported) return;
      app.sim?.send({
        v: PROTOCOL_VERSION,
        type: 'setWaypoint',
        pos: { ...localCtrl.site.workSitePos },
        label: 'Pump Basin #1',
      });
      ui.say('Waypoint set: Pump Basin #1.');
    },
  });

  const bindRing = (spec: RingSpec | undefined): void => {
    curSpec = spec;
    lastSyncedFill = -1;
    lastSyncedRk = '';
    localCtrl = null;
    tilePack = null;
    lastView = null;

    if (!spec) {
      postRender({ type: 'clear' });
      ui.update(null);
      return;
    }

    const rk = safeRingKey(spec);
    const saved = loadSavedSnapshot(storage, rk);
    const env = resolveBaseWorldgenForBasin(spec);
    localCtrl = createPumpBasinController(spec, {
      baseGround: env.baseGround,
      baseWater: env.baseWater,
      initialSnapshot: saved,
    });
    tilePack = buildBoundedBaseTilesForBasin(spec, localCtrl.site, env);

    if (simPort && saved) {
      postSim({ type: 'importSnapshot', ringKey: rk, snapshot: saved });
    } else if (simPort) {
      postSim({ type: 'pollState' });
    }
    pushRenderTiles(localCtrl.state.fillProgress, true);
    refresh();
  };

  const refresh = (): void => {
    if (stopped || !localCtrl) return;
    if (!simPort) {
      localCtrl.stepAt(curTimeS);
      lastView = localCtrl.viewSnapshot(curPos, curTimeS);
      pushRenderTiles(localCtrl.state.fillProgress);
    } else if (lastView === null) {
      lastView = localCtrl.viewSnapshot(curPos, curTimeS);
    }
    lastUiSyncTimeS = curTimeS;
    ui.update(lastView);
  };

  const onSimMessage = (ev: MessageEvent<unknown>): void => {
    if (stopped) return;
    const msg = ev?.data as Partial<PumpBasinSimStateMessage> | undefined;
    if (msg?.type !== 'stateSync' || !localCtrl || msg.ringKey !== localCtrl.ringKey) {
      return;
    }
    if (msg.snapshot) {
      localCtrl.importSnapshot(msg.snapshot);
      saveSnapshotSafe(storage, localCtrl.ringKey, msg.snapshot);
    }
    if (msg.view) {
      lastView = msg.view;
      lastUiSyncTimeS = curTimeS;
      pushRenderTiles(msg.view.fillProgress);
      ui.update(msg.view);
    }
  };

  if (simPort) {
    try {
      simPort.addEventListener('message', onSimMessage);
      simPort.start?.();
    } catch {
      simPort = null;
    }
  }
  if (renderPort) {
    try {
      renderPort.start?.();
    } catch {
      renderPort = null;
    }
  }

  const offView = app.sim?.on('view', (v) => {
    if (stopped || !v?.pos) return;
    curPos = v.pos;
    if (typeof v.timeS === 'number' && Number.isFinite(v.timeS) && v.timeS >= 0) {
      curTimeS = v.timeS;
    }
    if (!localCtrl?.site.supported) return;
    const site = localCtrl.site;
    const prevInside = lastView?.insideWorkZone ?? false;
    const nearSite =
      Math.abs(v.pos.u - site.workSitePos.u) <= site.workSiteRadiusM + 2 &&
      Math.abs(v.pos.ts0 - site.workSitePos.ts0) <= 1;
    if (nearSite !== prevInside || Math.abs(curTimeS - lastUiSyncTimeS) >= 0.25) {
      if (simPort) {
        lastView = localCtrl.viewSnapshot(curPos, curTimeS);
        lastUiSyncTimeS = curTimeS;
        ui.update(lastView);
      } else {
        refresh();
      }
    }
  });

  const offRing = app.onRingChange?.((next) => {
    if (stopped) return;
    if (typeof next.timeS === 'number' && Number.isFinite(next.timeS) && next.timeS >= 0) {
      curTimeS = next.timeS;
    }
    if (next.spawn) curPos = { ...next.spawn };
    bindRing(next.spec);
  });

  bindRing(app.spec);
  const timer = setInterval(() => {
    if (stopped) return;
    if (simPort) postSim({ type: 'pollState' });
    else refresh();
  }, POLL_MS);

  void PUMP_BASIN_FLAG;

  return {
    refresh,
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      offView?.();
      offRing?.();
      postRender({ type: 'clear' });
      try {
        simPort?.removeEventListener('message', onSimMessage);
        simPort?.close();
        renderPort?.close();
      } catch {
        // Ignore close errors.
      }
      simPort = null;
      renderPort = null;
      ui.destroy();
    },
  };
}
