import { deltaPosS, normalisePos, type RingPos, type RingSpec } from '@arcward/core';
import type { App } from '../../app.ts';
import { type AgentExplorerEngine, clampAirborneCylinderAltitude } from '../engine.ts';
import {
  AGENT_WORLD_SIGNAL_EVENTS,
  type AgentWorldSignalsState,
  createEmptyWorldSignalsState,
  parseAgentWorldSignalEvent,
} from '../signals.ts';
import type { AgentExplorerSnapshot } from '../types.ts';
import {
  hasOpenModalOrAriaDialog,
  isAnyEditableTarget,
  isCleanViewActive,
  prefersReducedMotion,
  readPlayerPos,
  safeCall,
  shouldToggleAgentExplorerKey,
} from './guards.ts';
import { type AgentExplorerController, MANUAL_MOVE_CODES } from './types.ts';

export function computeRideAlongTeleport(
  app: App,
  win: Window | undefined,
  activeSpec: RingSpec | undefined,
  sharedWorld: boolean,
  snap: AgentExplorerSnapshot,
  smooth: boolean,
  lastRideCamPos: RingPos | null,
): RingPos | null {
  if (sharedWorld || !app.sim) return null;
  const behindM = snap.form === 'ship' ? 28 : snap.form === 'flycycle' ? 14 : 6;
  const elevOffsetM = snap.form === 'explorer' ? 2.2 : 5.0;
  const rawH = activeSpec
    ? clampAirborneCylinderAltitude(snap.pos.h + elevOffsetM, activeSpec)
    : snap.pos.h + elevOffsetM;
  const rawPos: RingPos = {
    ts0: snap.pos.ts0,
    s: snap.pos.s - Math.cos(snap.yawRad) * behindM,
    u: snap.pos.u - Math.sin(snap.yawRad) * behindM,
    h: rawH,
  };
  return finalizeAndSendTeleport(app, win, activeSpec, snap, rawPos, smooth, lastRideCamPos);
}

function finalizeAndSendTeleport(
  app: App,
  win: Window | undefined,
  activeSpec: RingSpec | undefined,
  snap: AgentExplorerSnapshot,
  rawPos: RingPos,
  smooth: boolean,
  lastRideCamPos: RingPos | null,
): RingPos {
  const targetCamPos: RingPos = activeSpec
    ? normalisePos(rawPos, activeSpec.circumferenceM)
    : rawPos;
  let camPos = targetCamPos;
  if (smooth && lastRideCamPos && activeSpec && !prefersReducedMotion(win)) {
    const ds = deltaPosS(lastRideCamPos, targetCamPos, activeSpec.circumferenceM);
    const du = targetCamPos.u - lastRideCamPos.u;
    const dh = targetCamPos.h - lastRideCamPos.h;
    if (Math.hypot(ds, du, dh) <= 400) {
      const alpha = 0.45;
      camPos = normalisePos(
        {
          ts0: lastRideCamPos.ts0,
          s: lastRideCamPos.s + ds * alpha,
          u: lastRideCamPos.u + du * alpha,
          h: lastRideCamPos.h + dh * alpha,
        },
        activeSpec.circumferenceM,
      );
    }
  }
  const lookPitch = snap.form === 'explorer' ? -0.14 : -0.18;
  app.sim?.send({ v: 1, type: 'teleport', pos: camPos, look: [snap.yawRad, lookPitch] });
  return camPos;
}

interface InputListenersParams {
  readonly app: App;
  readonly doc: Document | undefined;
  readonly win: Window | undefined;
  readonly controller: AgentExplorerController;
  readonly engine: AgentExplorerEngine | null;
  isStopped(): boolean;
  isOpen(): boolean;
  getRideAlongId(): string | null;
  getActiveSpec(): RingSpec | undefined;
  getPillBtn(): HTMLButtonElement | null;
  getRoot(): HTMLDivElement | null;
  getFallbackSignals(): AgentWorldSignalsState;
  setFallbackSignals(next: AgentWorldSignalsState): void;
  renderHud(): void;
  dispatchStatus(): void;
}

export function attachAgentExplorerListeners(params: InputListenersParams): () => void {
  const { doc, win, controller, engine } = params;
  const seenSignalEvents = new WeakSet<Event>();
  let pointerDragStart: { x: number; y: number } | null = null;

  const isInsideHud = (target: EventTarget | null): boolean => {
    const root = params.getRoot();
    if (!root || !target) return false;
    try {
      return typeof root.contains === 'function' && root.contains(target as Node);
    } catch {
      return false;
    }
  };

  // Capture-phase keyboard handler so Escape closes cleanly before input capture calls preventDefault(),
  // and manual movement keys yield spectator ride-along cleanly back to the human explorer.
  const onKeyDown = (e: KeyboardEvent): void => {
    if (params.isStopped()) return;
    if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return;
    const open = params.isOpen();
    if (params.getRideAlongId() !== null && !isAnyEditableTarget(e, doc)) {
      if (
        (e.key === 'Escape' || e.code === 'Escape') &&
        !e.altKey &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey
      ) {
        if (!isCleanViewActive(doc) && !hasOpenModalOrAriaDialog(doc)) {
          controller.setRideAlong(null);
          if (open) {
            e.preventDefault();
            e.stopPropagation();
            controller.setOpen(false);
            params.getPillBtn()?.focus?.();
          }
          return;
        }
      } else if (!e.altKey && !e.ctrlKey && !e.metaKey && MANUAL_MOVE_CODES.has(e.code ?? '')) {
        controller.setRideAlong(null);
        return;
      }
    }
    if (
      (e.key === 'Escape' || e.code === 'Escape') &&
      !e.altKey &&
      !e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      open
    ) {
      if (isAnyEditableTarget(e, doc) || isCleanViewActive(doc) || hasOpenModalOrAriaDialog(doc)) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      controller.setOpen(false);
      params.getPillBtn()?.focus?.();
      return;
    }
    if (shouldToggleAgentExplorerKey(e, doc)) {
      e.preventDefault();
      e.stopPropagation();
      controller.setOpen(!open);
    }
  };

  const onPointerDown = (e: Event): void => {
    if (params.isStopped() || params.getRideAlongId() === null) return;
    if (isInsideHud(e.target)) return;
    const pe = e as PointerEvent;
    pointerDragStart = { x: pe.clientX ?? 0, y: pe.clientY ?? 0 };
  };
  const onPointerMove = (e: Event): void => {
    if (params.isStopped() || params.getRideAlongId() === null || !pointerDragStart) return;
    const pe = e as PointerEvent;
    const dx = (pe.clientX ?? 0) - pointerDragStart.x;
    const dy = (pe.clientY ?? 0) - pointerDragStart.y;
    if (dx * dx + dy * dy >= 16) {
      pointerDragStart = null;
      controller.setRideAlong(null);
    }
  };
  const onPointerUp = (): void => {
    pointerDragStart = null;
  };

  // Passive M3/M4/M5 cross-feature signal listeners with strict doc -> win event deduplication.
  const onWorldSignal = (e: Event): void => {
    if (params.isStopped() || !e) return;
    if (seenSignalEvents.has(e)) return;
    seenSignalEvents.add(e);
    const detail = (e as CustomEvent<unknown>).detail;
    const anchorPos = engine?.selectedSnapshot()?.pos ?? readPlayerPos(params.app);
    const parsed = parseAgentWorldSignalEvent(e.type, detail, anchorPos, params.getActiveSpec());
    if (!parsed) return;
    if (engine) {
      engine.observeWorldSignal(parsed);
    } else {
      const fb = params.getFallbackSignals();
      params.setFallbackSignals({
        shelter: parsed.kind === 'shelter' ? parsed : fb.shelter,
        fauna: parsed.kind === 'fauna' ? parsed : fb.fauna,
        transit: parsed.kind === 'transit' ? parsed : fb.transit,
        lastEventKind: parsed.kind,
        receivedCount: fb.receivedCount + 1,
      });
    }
    if (params.isOpen()) params.renderHud();
    params.dispatchStatus();
  };

  win?.addEventListener('keydown', onKeyDown, true);
  win?.addEventListener('pointerdown', onPointerDown);
  win?.addEventListener('pointermove', onPointerMove);
  win?.addEventListener('pointerup', onPointerUp);
  for (const eventName of AGENT_WORLD_SIGNAL_EVENTS) {
    safeCall(() => doc?.addEventListener?.(eventName, onWorldSignal as EventListener));
    safeCall(() => win?.addEventListener?.(eventName, onWorldSignal as EventListener));
  }

  return () => {
    pointerDragStart = null;
    safeCall(() => win?.removeEventListener('keydown', onKeyDown, true));
    safeCall(() => win?.removeEventListener('pointerdown', onPointerDown));
    safeCall(() => win?.removeEventListener('pointermove', onPointerMove));
    safeCall(() => win?.removeEventListener('pointerup', onPointerUp));
    for (const eventName of AGENT_WORLD_SIGNAL_EVENTS) {
      safeCall(() => doc?.removeEventListener?.(eventName, onWorldSignal as EventListener));
      safeCall(() => win?.removeEventListener?.(eventName, onWorldSignal as EventListener));
    }
    params.setFallbackSignals(createEmptyWorldSignalsState());
  };
}
