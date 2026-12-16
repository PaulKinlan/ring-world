import {
  UNIVERSE_CHART_ACTION_EVENT,
  UNIVERSE_CHART_EVENT,
  UNIVERSE_CHART_READY_EVENT,
} from '@arcward/ui';
import type { AppRingUpdate } from '../../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../../keyboard-guards.ts';
import type { SystemSpaceAudioBridge } from '../audio.ts';
import {
  SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT,
  sanitizeSystemSpaceCraftEnvelope,
} from '../jump-sequence.ts';
import type { SystemSpaceSender } from '../render-bridge.ts';
import type { DiscoveredUniverseStore } from '../store.ts';
import type { SystemSpaceFlightHelpers } from './flight.ts';
import {
  clearOrbitalControls,
  shouldIgnoreSystemSpaceHotkey,
  syncKeyboardOrbitalControls,
} from './kinematics.ts';
import type { SystemSpaceTelemetry } from './telemetry.ts';
import {
  type AttachSystemSpaceOptions,
  ORBITAL_FLIGHT_KEYS,
  SYSTEM_SPACE_POLL_MS,
  SYSTEM_SPACE_RENDER_EVENT,
  SYSTEM_SPACE_STEP_S,
  SYSTEM_SPACE_TOGGLE_KEY,
  type SystemSpaceAppHandle,
  type SystemSpaceBootState,
  safeCall,
  safeDispatchEvent,
  safeRimPorts,
  safeRingKey,
} from './types.ts';
import { releaseV3Styles } from './ui.ts';

interface SystemSpaceEventsContext {
  readonly app: SystemSpaceAppHandle;
  readonly opts: AttachSystemSpaceOptions;
  readonly doc: Document | undefined;
  readonly win: Window | undefined;
  readonly state: SystemSpaceBootState;
  readonly store: DiscoveredUniverseStore;
  readonly renderSender: SystemSpaceSender | null;
  readonly audioBridge: SystemSpaceAudioBridge;
  readonly telemetry: SystemSpaceTelemetry;
  readonly flight: SystemSpaceFlightHelpers;
}

export function attachSystemSpaceListeners(ectx: SystemSpaceEventsContext): () => void {
  const { app, opts, doc, win, state, store, renderSender, audioBridge, telemetry, flight } = ectx;

  const hasOtherOpenDialog = (self: unknown): boolean => {
    if (!doc || typeof doc.querySelectorAll !== 'function') return false;
    try {
      const dialogs = doc.querySelectorAll('dialog[open]');
      for (let i = 0; i < dialogs.length; i++) {
        if (dialogs[i] !== self) return true;
      }
    } catch {
      // Ignore stub document querySelectorAll errors.
    }
    return false;
  };

  const onKeyDownCapture = (e: KeyboardEvent): void => {
    if (state.stopped || !doc || e.code !== 'Escape') return;
    if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return;
    if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) return;
    let domDialog: { open?: boolean; hasAttribute?: (name: string) => boolean } | null = null;
    try {
      domDialog =
        (doc.querySelector?.('dialog.aw-uchart-dialog') as
          | { open?: boolean; hasAttribute?: (name: string) => boolean }
          | null
          | undefined) ?? null;
    } catch {
      domDialog = null;
    }
    const isChartOpen = domDialog
      ? typeof domDialog.open === 'boolean'
        ? domDialog.open
        : Boolean(domDialog.hasAttribute?.('open'))
      : state.dialogOpen;
    if (!isChartOpen) return;
    if (hasOtherOpenDialog(domDialog)) return;
    e.preventDefault();
    e.stopPropagation();
    state.dialogOpen = false;
    telemetry.emitUi(false);
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (state.stopped || !doc) return;
    if (e.code === SYSTEM_SPACE_TOGGLE_KEY) {
      if (shouldIgnoreSystemSpaceHotkey(e, doc)) return;
      e.preventDefault();
      const domDialog = doc.querySelector?.('dialog.aw-uchart-dialog') as
        | { open?: boolean; hasAttribute?: (name: string) => boolean }
        | null
        | undefined;
      if (domDialog) {
        const isOpen =
          typeof domDialog.open === 'boolean'
            ? domDialog.open
            : Boolean(domDialog.hasAttribute?.('open'));
        state.dialogOpen = !isOpen;
      } else {
        state.dialogOpen = !state.dialogOpen;
      }
      telemetry.emitUi(state.dialogOpen);
      return;
    }
    if (state.mode !== 'whole-ring-reveal' || !ORBITAL_FLIGHT_KEYS.has(e.code)) return;
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) return;
    if (hasOpenModalDialog(doc)) return;
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return;
    if (doc.body?.classList?.contains?.('aw-clean')) return;
    state.heldOrbitalKeys.add(e.code);
    syncKeyboardOrbitalControls(state);
  };

  const seenEnvelopeEvents = new WeakSet<Event>();
  const onCraftEnvelopeEvent = (ev: Event): void => {
    if (state.stopped || seenEnvelopeEvents.has(ev)) return;
    seenEnvelopeEvents.add(ev);
    const snap = sanitizeSystemSpaceCraftEnvelope((ev as CustomEvent<unknown>).detail);
    if (!snap) return;
    state.craftEnvelope = snap;
    telemetry.emitUi();
  };

  const onKeyUp = (e: KeyboardEvent): void => {
    if (state.stopped || !state.heldOrbitalKeys.has(e.code)) return;
    state.heldOrbitalKeys.delete(e.code);
    if (state.heldOrbitalKeys.size === 0) {
      clearOrbitalControls(state);
    } else {
      syncKeyboardOrbitalControls(state);
    }
  };

  const onBlur = (): void => {
    if (state.stopped) return;
    clearOrbitalControls(state);
  };

  const onReady = (): void => {
    if (state.stopped) return;
    telemetry.emitUi(state.dialogOpen ? true : undefined);
  };

  const onAction = (ev: Event): void => {
    if (state.stopped) return;
    const rawDetail = (ev as CustomEvent<unknown>).detail;
    if (!rawDetail || typeof rawDetail !== 'object' || Array.isArray(rawDetail)) return;
    const d = rawDetail as Record<string, unknown>;
    const action = Object.hasOwn(d, 'action') ? d.action : undefined;
    if (action === 'launch-rim-port') {
      flight.launchFromRimPort();
    } else if (action === 'return-rim-port') {
      flight.returnToRimPort();
    } else if (action === 'select-system') {
      const systemId = Object.hasOwn(d, 'systemId') ? d.systemId : undefined;
      if (typeof systemId === 'string') {
        const target = store.find(systemId);
        if (target) {
          state.statusMessage = `Selected ${target.name} (${target.ringClass})`;
          telemetry.emitUi();
        }
      }
    } else if (action === 'jump-system') {
      const systemId = Object.hasOwn(d, 'systemId') ? d.systemId : undefined;
      if (typeof systemId === 'string') {
        const rawMethod = Object.hasOwn(d, 'method') ? d.method : undefined;
        const method = rawMethod === 'jump-drive' ? 'jump-drive' : 'gate';
        flight.jumpToSystem(systemId, method);
      }
    }
  };

  const offRingChange = app.onRingChange?.((next: AppRingUpdate) => {
    if (state.stopped || !next || typeof next !== 'object') return;
    flight.stopLoop();
    const prevRingKey = state.activeRingKey;
    const wasInFlight = state.mode !== 'on-ring';
    if (prevRingKey) renderSender?.clear(prevRingKey);
    state.mode = 'on-ring';
    state.phaseElapsedS = 0;
    state.blendAlpha = 0;
    state.launchArcProgress = 0;
    state.hasOrbitalStarState = false;
    clearOrbitalControls(state);
    state.activePort = null;
    state.craftEnvelope = null;
    if (wasInFlight && next.mode === undefined) {
      flight.restorePreLaunchMode();
    } else {
      state.preLaunchMode = null;
    }
    state.activeSpec = next.spec;
    if (!state.activeSpec) {
      state.activeRingKey = '';
      state.ports = [];
      state.statusMessage = 'Ready at rim gate';
      safeDispatchEvent(doc, UNIVERSE_CHART_EVENT, { active: false, openDialog: false });
      safeDispatchEvent(doc, SYSTEM_SPACE_RENDER_EVENT, { active: false });
      return;
    }
    state.activeRingKey = safeRingKey(state.activeSpec);
    state.ports = safeRimPorts(state.activeSpec);
    store.registerRing(state.activeSpec);
    audioBridge.onRingSwap(state.activeSpec);
    state.statusMessage = `Arrived at ${state.activeSpec.name}`;
    telemetry.emitUi();
  });

  win?.addEventListener('keydown', onKeyDownCapture, true);
  win?.addEventListener('keydown', onKeyDown);
  win?.addEventListener('keyup', onKeyUp);
  win?.addEventListener('blur', onBlur);
  doc?.addEventListener(UNIVERSE_CHART_READY_EVENT, onReady);
  doc?.addEventListener(UNIVERSE_CHART_ACTION_EVENT, onAction);
  doc?.addEventListener(SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeEvent, { passive: true });
  win?.addEventListener(SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeEvent, { passive: true });

  const pollMs =
    opts.pollMs === 0
      ? 0
      : typeof opts.pollMs === 'number' && Number.isFinite(opts.pollMs) && opts.pollMs > 0
        ? Math.max(16, Math.min(60_000, opts.pollMs))
        : SYSTEM_SPACE_POLL_MS;
  const pollTimer =
    pollMs > 0
      ? setInterval(() => {
          if (state.stopped) return;
          if (
            state.mode === 'rim-launch' ||
            state.mode === 'whole-ring-reveal' ||
            state.mode === 'system-space'
          ) {
            if (!state.rafId) flight.stepFlight(SYSTEM_SPACE_STEP_S);
          } else {
            telemetry.emitUi();
          }
        }, pollMs)
      : null;

  telemetry.emitUi();

  return (): void => {
    if (state.stopped) return;
    state.stopped = true;
    safeCall(flight.stopLoop);
    clearOrbitalControls(state);
    state.hasOrbitalStarState = false;
    state.craftEnvelope = null;
    if (pollTimer !== null) safeCall(() => clearInterval(pollTimer));
    safeCall(offRingChange);
    safeCall(() => win?.removeEventListener('keydown', onKeyDownCapture, true));
    safeCall(() => win?.removeEventListener('keydown', onKeyDown));
    safeCall(() => win?.removeEventListener('keyup', onKeyUp));
    safeCall(() => win?.removeEventListener('blur', onBlur));
    safeCall(() => doc?.removeEventListener(UNIVERSE_CHART_READY_EVENT, onReady));
    safeCall(() => doc?.removeEventListener(UNIVERSE_CHART_ACTION_EVENT, onAction));
    safeCall(() =>
      doc?.removeEventListener(SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeEvent),
    );
    safeCall(() =>
      win?.removeEventListener(SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeEvent),
    );
    if (state.v3StripEl) {
      safeCall(() => state.v3StripEl?.remove());
      state.v3StripEl = null;
      state.v3BadgeEl = null;
      state.v3MetaEl = null;
      state.v3DetailEl = null;
    }
    if (state.hasV3Style) {
      state.hasV3Style = false;
      releaseV3Styles(doc);
    }
    if (state.mode !== 'on-ring') {
      safeCall(flight.restorePreLaunchMode);
    } else {
      state.preLaunchMode = null;
    }
    state.mode = 'on-ring';
    state.activePort = null;
    safeCall(() => renderSender?.clear(state.activeRingKey));
    safeCall(() => renderSender?.close());
    safeCall(() => audioBridge.stop());
    safeDispatchEvent(doc, UNIVERSE_CHART_EVENT, { active: false });
    safeDispatchEvent(doc, SYSTEM_SPACE_RENDER_EVENT, { active: false });
  };
}
