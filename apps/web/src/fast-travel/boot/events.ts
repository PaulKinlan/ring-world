import type { App } from '../../app.ts';
import {
  isCleanViewActive,
  isEditableKeyTarget,
  shouldHandlePanelEscape,
} from '../../keyboard-guards.ts';
import {
  buildOnlineRelayDestination,
  buildShelterBeaconDestination,
  FAST_TRAVEL_BEACON_EVENT,
  FAST_TRAVEL_RELAY_EVENT,
  type FastTravelMode,
  type FastTravelPose,
  type HeightSampler,
  type ScenicDestination,
  shouldToggleFastTravelKey,
} from '../model.ts';
import { createEscapeGuardDoc, hasOtherAriaModal, hasOtherOpenDialog } from './dom.ts';

interface FastTravelEventsDeps {
  readonly app: App;
  readonly doc: Document | undefined;
  readonly win: Window | undefined;
  readonly isStopped: () => boolean;
  readonly isOpen: () => boolean;
  readonly setOpen: (next: boolean) => void;
  readonly getDialogEl: () => HTMLDialogElement | null;
  readonly onDialogClosedByNative: () => void;
  readonly readOriginPose: () => FastTravelPose;
  readonly getSampler: () => HeightSampler;
  readonly setLiveBeacon: (dest: ScenicDestination) => void;
  readonly setLiveRelay: (dest: ScenicDestination) => void;
  readonly renderLive: () => void;
  readonly setStatus: (msg: string) => void;
  readonly setLastViewPose: (pose: FastTravelPose) => void;
  readonly onResetRing: () => void;
}

/** Wires keyboard/dialog, live beacon/relay events, `sim.on('view')`, and `onRingChange`. */
export function attachFastTravelEvents(deps: FastTravelEventsDeps) {
  const { app, doc, win } = deps;
  const escapeGuardDoc = createEscapeGuardDoc(doc, deps.getDialogEl);

  const onDialogClick = (e: MouseEvent) => {
    const dialogEl = deps.getDialogEl();
    if (!dialogEl || e.target !== dialogEl) return;
    if (typeof dialogEl.getBoundingClientRect === 'function') {
      try {
        const rect = dialogEl.getBoundingClientRect();
        if (rect && rect.width > 0 && rect.height > 0) {
          const inside =
            e.clientX >= rect.left &&
            e.clientX <= rect.right &&
            e.clientY >= rect.top &&
            e.clientY <= rect.bottom;
          if (inside) return;
        }
      } catch {
        // Fall through on minimal DOM stubs.
      }
    }
    deps.setOpen(false);
  };

  const onDialogCancel = (e: Event) => {
    e.preventDefault();
    deps.setOpen(false);
  };

  const onDialogClose = () => {
    if (deps.isStopped()) return;
    deps.onDialogClosedByNative();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (deps.isStopped()) return;
    const dialogEl = deps.getDialogEl();
    const isCurrentlyOpen =
      deps.isOpen() || Boolean(dialogEl?.open || dialogEl?.hasAttribute?.('open'));
    if (isCurrentlyOpen && (e.code === 'Escape' || e.key === 'Escape')) {
      if (!shouldHandlePanelEscape(e, escapeGuardDoc)) return;
      e.preventDefault();
      e.stopPropagation();
      deps.setOpen(false);
      return;
    }
    if (isEditableKeyTarget(e, doc)) return;
    if (isCleanViewActive(doc)) return;
    if (doc && (hasOtherOpenDialog(doc, dialogEl) || hasOtherAriaModal(doc, dialogEl))) {
      return;
    }
    if (shouldToggleFastTravelKey(e)) {
      e.preventDefault();
      e.stopPropagation();
      deps.setOpen(!isCurrentlyOpen);
    }
  };

  const seenSignalEvents = new WeakSet<Event>();
  const onBeaconDeployed = (ev: Event): void => {
    if (deps.isStopped() || seenSignalEvents.has(ev)) return;
    seenSignalEvents.add(ev);
    const spec = app?.spec;
    if (!spec) return;
    const dest = buildShelterBeaconDestination(
      (ev as CustomEvent<unknown>).detail,
      spec,
      deps.readOriginPose().pos,
      deps.getSampler(),
    );
    if (!dest) return;
    deps.setLiveBeacon(dest);
    deps.renderLive();
    deps.setStatus(`${dest.label} ready in Fast Travel.`);
  };

  const onRelayRepaired = (ev: Event): void => {
    if (deps.isStopped() || seenSignalEvents.has(ev)) return;
    seenSignalEvents.add(ev);
    const spec = app?.spec;
    if (!spec) return;
    const dest = buildOnlineRelayDestination(
      (ev as CustomEvent<unknown>).detail,
      spec,
      deps.readOriginPose().pos,
      deps.getSampler(),
    );
    if (!dest) return;
    deps.setLiveRelay(dest);
    deps.renderLive();
    deps.setStatus(`${dest.label} ready in Fast Travel.`);
  };

  win?.addEventListener?.('keydown', onKeyDown, true);
  doc?.addEventListener?.(FAST_TRAVEL_BEACON_EVENT, onBeaconDeployed, { passive: true });
  win?.addEventListener?.(FAST_TRAVEL_BEACON_EVENT, onBeaconDeployed, { passive: true });
  doc?.addEventListener?.(FAST_TRAVEL_RELAY_EVENT, onRelayRepaired, { passive: true });
  win?.addEventListener?.(FAST_TRAVEL_RELAY_EVENT, onRelayRepaired, { passive: true });

  const offView = app.sim?.on?.('view', (m) => {
    if (deps.isStopped() || !m || typeof m !== 'object') return;
    if (m.pos && Array.isArray(m.look)) {
      deps.setLastViewPose({
        pos: { ...m.pos },
        look: [m.look[0] as number, m.look[1] as number],
        mode: (m.mode === 'fly' ? 'fly' : 'walk') as FastTravelMode,
      });
    }
  });

  const offRing = app.onRingChange?.(() => {
    if (deps.isStopped()) return;
    deps.onResetRing();
  });

  const detach = (): void => {
    win?.removeEventListener?.('keydown', onKeyDown, true);
    doc?.removeEventListener?.(FAST_TRAVEL_BEACON_EVENT, onBeaconDeployed);
    win?.removeEventListener?.(FAST_TRAVEL_BEACON_EVENT, onBeaconDeployed);
    doc?.removeEventListener?.(FAST_TRAVEL_RELAY_EVENT, onRelayRepaired);
    win?.removeEventListener?.(FAST_TRAVEL_RELAY_EVENT, onRelayRepaired);
    try {
      offView?.();
    } catch {
      // Ignore teardown errors.
    }
    try {
      offRing?.();
    } catch {
      // Ignore teardown errors.
    }
  };

  return { onDialogClick, onDialogCancel, onDialogClose, detach };
}
