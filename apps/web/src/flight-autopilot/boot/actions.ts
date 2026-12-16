import { PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import type { App } from '../../app.ts';
import {
  applyAutopilotAltitudePreset,
  applyAutopilotHeadingSnap,
  buildAutopilotCircuitShareUrl,
  buildAutopilotTelemetry,
  clampContourAglM,
  engageAutopilotPreset,
  type FlightAutopilotAltitudePresetId,
  type FlightAutopilotHeadingSnapId,
  type FlightAutopilotPose,
  type FlightAutopilotPresetId,
  type FlightAutopilotYieldReason,
  getFlightAutopilotAltitudePreset,
  getFlightAutopilotPreset,
  stepAutopilotSession,
} from '../model.ts';
import { syncFlightAutopilotUi } from './sync-ui.ts';
import {
  type AttachFlightAutopilotOptions,
  type FlightAutopilotDomRefs,
  type FlightAutopilotState,
  isFlightAutopilotCleanViewActive,
  ringSamplerKey,
  yieldMessage,
} from './types.ts';

export interface FlightAutopilotActionsContext {
  readonly app: App;
  readonly opts: AttachFlightAutopilotOptions;
  readonly doc: Document | undefined;
  readonly win: Window | undefined;
  readonly nowMs: () => number;
  readonly autoStartLoop: boolean;
  readonly state: FlightAutopilotState;
  readonly dom: FlightAutopilotDomRefs;
}

export interface FlightAutopilotActions {
  readCurrentPose(): FlightAutopilotPose;
  setStatus(msg: string): void;
  ensureHeightSamplerLoaded(spec: RingSpec | undefined): void;
  cancelLoop(): void;
  syncUi(): void;
  step(dtS?: number): FlightAutopilotPose | null;
  startLoop(): void;
  disengage(reason?: FlightAutopilotYieldReason): void;
  setPreset(preset: FlightAutopilotPresetId): void;
  setStayOnLandStrip(next: boolean): void;
  setContourFollow(next: boolean): void;
  setContourTargetAgl(aglM: number): number;
  startScenicCircuit(): void;
  startOrbitalClimb(): void;
  setCircuitLoop(next: boolean): void;
  getCircuitShareUrl(): string | null;
  copyCircuitLink(): Promise<boolean>;
  setAltitudePreset(id: FlightAutopilotAltitudePresetId): number;
  snapHeading(id: FlightAutopilotHeadingSnapId): void;
  setOpen(next: boolean): void;
}

/** Creates the stateful autopilot control, simulation loop, clipboard, and dialog actions. */
export function createFlightAutopilotActions(
  ctx: FlightAutopilotActionsContext,
): FlightAutopilotActions {
  const { app, opts, doc, win, nowMs, autoStartLoop, state, dom } = ctx;
  const { session } = state;

  const isReducedMotion = (): boolean => {
    if (opts.reducedMotion !== undefined) return opts.reducedMotion;
    try {
      return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  };

  const readCurrentPose = (): FlightAutopilotPose => {
    try {
      const live = app.readLiveView?.();
      if (live?.pos) {
        return {
          pos: { ...live.pos },
          look: [live.look[0], live.look[1]],
        };
      }
      const cur = app.readCurrentView?.();
      if (cur?.pos) {
        return {
          pos: { ...cur.pos },
          look: [cur.look[0], cur.look[1]],
        };
      }
    } catch {
      // Fall back to session pose if app view snapshot is unavailable.
    }
    return {
      pos: { ...session.pos },
      look: [session.yawRad, session.pitchRad],
    };
  };

  const setStatus = (msg: string): void => {
    if (dom.statusEl) dom.statusEl.textContent = msg;
  };

  const ensureHeightSamplerLoaded = (spec: RingSpec | undefined): void => {
    if (!spec || opts.sampleHeightM) return;
    const key = ringSamplerKey(spec);
    if (state.cachedSampler && state.cachedSamplerKey === key) return;
    if (state.samplerLoadingKey === key) return;
    state.samplerLoadingKey = key;
    void import('../../shared/worldgen-height-shim.ts')
      .then((wg) => {
        if (state.stopped || ringSamplerKey(state.activeSpec) !== key) return;
        const ringCtx = wg.ringContext(spec);
        state.cachedSampler = (ts0, s, u) => wg.heightAt(ringCtx, ts0, s, u);
        state.cachedSamplerKey = key;
      })
      .catch(() => {
        if (state.samplerLoadingKey === key) state.samplerLoadingKey = '';
      });
  };

  const cancelLoop = (): void => {
    if (state.rafId !== null && win && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(state.rafId);
    }
    state.rafId = null;
    state.lastTickMs = null;
  };

  const syncUi = (): void => {
    syncFlightAutopilotUi(state, dom, doc, readCurrentPose, setStatus);
  };

  const step = (dtS?: number): FlightAutopilotPose | null => {
    if (state.stopped || session.preset === 'off' || !state.activeSpec) return null;
    const pose = stepAutopilotSession(
      session,
      state.activeSpec,
      dtS ?? 1 / 60,
      state.cachedSampler,
      isReducedMotion(),
    );
    if (!pose) return null;
    app.sim?.send({
      v: PROTOCOL_VERSION,
      type: 'teleport',
      pos: pose.pos,
      look: [pose.look[0], pose.look[1]],
    });
    syncUi();
    return pose;
  };

  const startLoop = (): void => {
    if (!autoStartLoop || state.stopped || session.preset === 'off') return;
    if (state.rafId !== null || !win || typeof win.requestAnimationFrame !== 'function') return;
    state.lastTickMs = nowMs();
    const tick = (): void => {
      state.rafId = null;
      if (state.stopped || session.preset === 'off') return;
      const now = nowMs();
      const dtS =
        state.lastTickMs !== null
          ? Math.max(0.004, Math.min(0.1, (now - state.lastTickMs) / 1000))
          : 1 / 60;
      state.lastTickMs = now;
      step(dtS);
      if (!state.stopped && (session.preset as FlightAutopilotPresetId) !== 'off') {
        state.rafId = win.requestAnimationFrame(tick);
      }
    };
    state.rafId = win.requestAnimationFrame(tick);
  };

  const disengage = (reason: FlightAutopilotYieldReason = 'manual-mode'): void => {
    cancelLoop();
    const wasActive = session.preset !== 'off';
    if (state.activeSpec) {
      engageAutopilotPreset(session, 'off', state.activeSpec, readCurrentPose());
    } else {
      session.preset = 'off';
      session.speedMps = 0;
      session.orbitTarget = null;
    }
    if (wasActive || reason === 'manual-mode') {
      setStatus(yieldMessage(reason));
    }
    syncUi();
  };

  const setPreset = (preset: FlightAutopilotPresetId): void => {
    if (state.stopped) return;
    if (preset === 'off') {
      disengage('manual-mode');
      return;
    }
    state.activeSpec = app?.spec ?? state.activeSpec;
    if (!state.activeSpec) return;

    ensureHeightSamplerLoaded(state.activeSpec);
    const origin = readCurrentPose();
    engageAutopilotPreset(session, preset, state.activeSpec, origin, state.cachedSampler);
    // Auto-switch to fly mode so terrain-following, circuit & orbit guidance runs unhindered.
    app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    const meta = getFlightAutopilotPreset(preset);
    setStatus(`Autopilot engaged: ${meta.label}. Move WASD, arrows, or drag to take over.`);
    syncUi();
    startLoop();
  };

  const setStayOnLandStrip = (next: boolean): void => {
    if (state.stopped) return;
    session.stayOnLandStrip = Boolean(next);
    setStatus(
      session.stayOnLandStrip
        ? 'O’Neill corridor guard: staying inside habitable land strips.'
        : 'O’Neill corridor guard: free flight across window strips enabled.',
    );
    syncUi();
  };

  const setContourFollow = (next: boolean): void => {
    if (state.stopped) return;
    session.contourFollow = Boolean(next);
    const clampedAgl = clampContourAglM(session.contourTargetAglM, state.activeSpec);
    session.contourTargetAglM = clampedAgl;
    setStatus(
      session.contourFollow
        ? `Terrain-contour AGL following enabled (target +${clampedAgl} m AGL).`
        : 'Terrain-contour AGL following disabled (fixed altitude hold).',
    );
    syncUi();
  };

  const setContourTargetAgl = (aglM: number): number => {
    if (state.stopped) return 0;
    state.activeSpec = app?.spec ?? state.activeSpec;
    const clampedAgl = clampContourAglM(aglM, state.activeSpec);
    session.contourFollow = true;
    session.contourTargetAglM = clampedAgl;
    session.contourAglExplicit = true;
    session.altitudePresetId = null;
    session.targetAglOverrideM = null;
    if (session.preset === 'circuit' && session.circuitPlan && state.activeSpec) {
      session.circuitPlan = {
        ...session.circuitPlan,
        waypoints: session.circuitPlan.waypoints.map((wp) => ({
          ...wp,
          targetAglM: clampedAgl,
        })),
      };
    }
    setStatus(`Contour AGL target set: +${clampedAgl} m AGL.`);
    syncUi();
    return clampedAgl;
  };

  const startScenicCircuit = (): void => {
    setPreset('circuit');
  };

  const startOrbitalClimb = (): void => {
    setPreset('orbital-climb');
  };

  const setCircuitLoop = (next: boolean): void => {
    if (state.stopped) return;
    session.circuitLoop = Boolean(next);
    setStatus(
      session.circuitLoop
        ? 'Scenic circuit looping enabled (continuous 4-stop laps).'
        : 'Scenic circuit single-pass mode (orbits Stop 4 on completion).',
    );
    syncUi();
  };

  const getCircuitShareUrl = (): string | null => {
    if (!state.activeSpec) return null;
    const t = buildAutopilotTelemetry(session, state.activeSpec);
    const stopPos =
      session.circuitPlan?.waypoints[t.circuit.stopIndex]?.pos ?? readCurrentPose().pos;
    return buildAutopilotCircuitShareUrl(state.activeSpec, stopPos, {
      baseHref:
        opts.baseHref ??
        (typeof win?.location?.href === 'string' && /^https?:\/\//i.test(win.location.href)
          ? win.location.href
          : undefined),
      pathname:
        opts.pathname ??
        (typeof win?.location?.pathname === 'string' &&
        win.location.pathname.startsWith('/') &&
        !win.location.pathname.startsWith('//')
          ? win.location.pathname
          : undefined),
      loop: session.circuitLoop,
      contourFollow: session.contourFollow,
      contourTargetAglM: clampContourAglM(session.contourTargetAglM, state.activeSpec),
      stopNumber: t.circuit.stopNumber,
    });
  };

  const writeClipboardText = async (text: string): Promise<boolean> => {
    if (typeof opts.copyText === 'function') {
      try {
        await opts.copyText(text);
        return true;
      } catch {
        return false;
      }
    }
    const nav = win?.navigator ?? (typeof navigator !== 'undefined' ? navigator : undefined);
    if (nav?.clipboard && typeof nav.clipboard.writeText === 'function') {
      try {
        await nav.clipboard.writeText(text);
        return true;
      } catch {
        // Fall through to execCommand fallback below.
      }
    }
    if (doc?.body && typeof doc.execCommand === 'function') {
      const ta = doc.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      doc.body.appendChild(ta);
      try {
        ta.select();
        return Boolean(doc.execCommand('copy'));
      } catch {
        return false;
      } finally {
        ta.remove();
      }
    }
    return false;
  };

  const copyCircuitLink = async (): Promise<boolean> => {
    if (state.stopped) return false;
    const url = getCircuitShareUrl();
    if (!url) return false;
    const ok = await writeClipboardText(url);
    if (state.stopped) return false;
    setStatus(
      ok
        ? 'Copied shareable 4-Stop Scenic Circuit link to clipboard.'
        : 'Could not copy Scenic Circuit link.',
    );
    if (dom.circuitCopyBtn) {
      dom.circuitCopyBtn.textContent = ok ? 'Copied' : 'Copy Failed';
      if (state.copyResetTimer !== null) clearTimeout(state.copyResetTimer);
      state.copyResetTimer = setTimeout(() => {
        state.copyResetTimer = null;
        if (!state.stopped && dom.circuitCopyBtn) {
          dom.circuitCopyBtn.textContent = 'Copy Circuit Link';
        }
      }, 1800);
    }
    return ok;
  };

  const setAltitudePreset = (id: FlightAutopilotAltitudePresetId): number => {
    if (state.stopped) return 0;
    state.activeSpec = app?.spec ?? state.activeSpec;
    if (!state.activeSpec) return 0;
    if (session.preset === 'off') {
      ensureHeightSamplerLoaded(state.activeSpec);
      engageAutopilotPreset(session, 'scenic', state.activeSpec, readCurrentPose());
      app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    }
    const targetM = applyAutopilotAltitudePreset(session, id, state.activeSpec);
    const meta = getFlightAutopilotAltitudePreset(id);
    setStatus(`Altitude preset set: ${meta.label} (target ${targetM.toLocaleString('en-US')} m).`);
    syncUi();
    startLoop();
    return targetM;
  };

  const snapHeading = (id: FlightAutopilotHeadingSnapId): void => {
    if (state.stopped) return;
    state.activeSpec = app?.spec ?? state.activeSpec;
    if (!state.activeSpec) return;
    const prevAltId = session.altitudePresetId;
    const prevAltOverride = session.targetAglOverrideM;
    if (session.preset === 'off' || session.preset === 'orbit') {
      ensureHeightSamplerLoaded(state.activeSpec);
      engageAutopilotPreset(session, 'scenic', state.activeSpec, readCurrentPose());
      session.altitudePresetId = prevAltId;
      session.targetAglOverrideM = prevAltOverride;
      app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    }
    const snap = applyAutopilotHeadingSnap(session, id);
    setStatus(`Heading snapped: ${snap.label} (${String(snap.headingDeg).padStart(3, '0')}°).`);
    syncUi();
    startLoop();
  };

  const setOpen = (next: boolean): void => {
    if (state.stopped) return;
    if (state.open === next) return;
    state.open = next;
    dom.pillBtn?.setAttribute('aria-expanded', next ? 'true' : 'false');
    if (dom.dialogEl) {
      if (next) {
        syncUi();
        if (typeof dom.dialogEl.showModal === 'function') {
          try {
            if (!dom.dialogEl.open) dom.dialogEl.showModal();
          } catch {
            dom.dialogEl.setAttribute('open', '');
          }
        } else {
          dom.dialogEl.setAttribute('open', '');
        }
      } else {
        state.open = false;
        if (typeof dom.dialogEl.close === 'function' && dom.dialogEl.open) {
          dom.dialogEl.close();
        } else {
          dom.dialogEl.removeAttribute('open');
        }
        if (!isFlightAutopilotCleanViewActive(doc)) dom.pillBtn?.focus?.();
      }
    }
  };

  return {
    readCurrentPose,
    setStatus,
    ensureHeightSamplerLoaded,
    cancelLoop,
    syncUi,
    step,
    startLoop,
    disengage,
    setPreset,
    setStayOnLandStrip,
    setContourFollow,
    setContourTargetAgl,
    startScenicCircuit,
    startOrbitalClimb,
    setCircuitLoop,
    getCircuitShareUrl,
    copyCircuitLink,
    setAltitudePreset,
    snapHeading,
    setOpen,
  };
}
