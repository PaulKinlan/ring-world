// Lazy-loaded `?flags=flight-autopilot` Terrain-Following Cruise & O'Neill Corridor Autopilot UI (#331, #2219).
// Guaranteed 0-overlap left-rail dock (`left: 14px; top: 374px;`), native `<dialog>` control panel,
// powered by `@arcward/sim`'s `stepFlightAutopilot`, instant manual yield on WASD/arrows/pointer-drag/
// Escape/onRingChange/stop, collision-free `Alt+Shift+=`, WCAG 2.2 AA, zero `innerHTML`,
// `#5106`-clean CSS, ref-counted `<style>`, and idempotent `stop()`.
import { PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import type { FlightAutopilotHeightSampler } from '@arcward/sim';
import type { App, AppRingUpdate } from '../app.ts';
import { isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  buildAutopilotTelemetry,
  createFlightAutopilotSession,
  engageAutopilotPreset,
  FLIGHT_AUTOPILOT_HOTKEY_LABEL,
  FLIGHT_AUTOPILOT_PRESETS,
  type FlightAutopilotPose,
  type FlightAutopilotPresetId,
  type FlightAutopilotTelemetry,
  type FlightAutopilotYieldReason,
  getFlightAutopilotPreset,
  isAutopilotManualOverrideKey,
  isPointerDragOverThreshold,
  shouldToggleFlightAutopilotKey,
  stepAutopilotSession,
} from './model.ts';

const STYLE_ID = 'aw-flight-autopilot-styles';
const styleRefCounts = new WeakMap<Document, number>();

export interface FlightAutopilotController {
  readonly open: boolean;
  readonly active: boolean;
  readonly preset: FlightAutopilotPresetId;
  readonly stayOnLandStrip: boolean;
  setOpen(next: boolean): void;
  setPreset(preset: FlightAutopilotPresetId): void;
  setStayOnLandStrip(next: boolean): void;
  disengage(reason?: FlightAutopilotYieldReason): void;
  step(dtS?: number): FlightAutopilotPose | null;
  telemetry(): FlightAutopilotTelemetry;
  stop(): void;
}

export interface AttachFlightAutopilotOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly nowMs?: () => number;
  readonly reducedMotion?: boolean;
  readonly sampleHeightM?: FlightAutopilotHeightSampler;
  readonly autoStartLoop?: boolean;
}

const FLIGHT_AUTOPILOT_CSS = `
.aw-fa-host {
  position: fixed;
  left: 14px;
  top: 374px;
  z-index: 26;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #f0f6fc;
}
html.aw-clean .aw-fa-host,
body:has(.aw-ui.aw-clean) .aw-fa-host {
  display: none;
}
.aw-fa-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 36px;
  padding: 6px 12px;
  border-radius: 10px;
  border: 1px solid rgba(125, 211, 252, 0.45);
  background: rgba(11, 18, 32, 0.92);
  color: #f0f6fc;
  font: 600 13px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  cursor: pointer;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42);
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-fa-pill[data-active="true"] {
  border-color: rgba(56, 189, 248, 0.92);
  background: rgba(12, 54, 84, 0.94);
}
.aw-fa-pill:hover,
.aw-fa-btn:hover,
.aw-fa-quick-off:hover {
  background: rgba(24, 42, 74, 0.96);
  border-color: rgba(125, 211, 252, 0.85);
}
.aw-fa-pill:focus-visible,
.aw-fa-btn:focus-visible,
.aw-fa-quick-off:focus-visible,
.aw-fa-switch:focus-visible {
  outline: 2px solid #7ee7ff;
  outline-offset: 2px;
}
.aw-fa-kbd {
  font: 600 11px/1 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: #bae6fd;
  background: rgba(56, 189, 248, 0.16);
  border: 1px solid rgba(125, 211, 252, 0.35);
  border-radius: 5px;
  padding: 2px 5px;
}
.aw-fa-quick-off {
  appearance: none;
  min-height: 36px;
  padding: 6px 10px;
  border-radius: 10px;
  border: 1px solid rgba(248, 113, 113, 0.65);
  background: rgba(69, 18, 24, 0.92);
  color: #fee2e2;
  font: 600 12px/1.2 system-ui, -apple-system, sans-serif;
  cursor: pointer;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42);
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-fa-quick-off[hidden],
.aw-fa-strip-row[hidden] {
  display: none;
}
.aw-fa-dialog {
  width: min(500px, calc(100vw - 28px));
  max-height: min(640px, calc(100vh - 48px));
  margin: auto;
  padding: 16px;
  border-radius: 14px;
  border: 1px solid rgba(125, 211, 252, 0.48);
  background: rgba(10, 16, 28, 0.96);
  color: #f0f6fc;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
  overflow-y: auto;
}
.aw-fa-dialog::backdrop {
  background: rgba(4, 8, 16, 0.64);
  backdrop-filter: blur(4px);
}
.aw-fa-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}
.aw-fa-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: #f8fafc;
}
.aw-fa-sub {
  margin: 3px 0 0;
  font-size: 12px;
  color: #cbd5e1;
}
.aw-fa-modes {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(196px, 1fr));
  gap: 8px;
  margin-top: 10px;
}
.aw-fa-btn {
  appearance: none;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  text-align: left;
  border: 1px solid rgba(125, 211, 252, 0.34);
  background: rgba(18, 30, 52, 0.92);
  color: #f0f6fc;
  border-radius: 10px;
  min-height: 44px;
  padding: 9px 11px;
  font: 600 13px/1.25 system-ui, -apple-system, sans-serif;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-fa-btn[aria-pressed="true"] {
  background: rgba(14, 116, 144, 0.8);
  border-color: #7ee7ff;
  color: #ffffff;
}
.aw-fa-btn-desc {
  font-size: 11px;
  font-weight: 400;
  color: #dbeafe;
}
.aw-fa-close {
  appearance: none;
  border: 1px solid rgba(125, 211, 252, 0.36);
  background: rgba(20, 34, 58, 0.92);
  color: #f0f6fc;
  border-radius: 8px;
  min-height: 32px;
  padding: 4px 10px;
  font: 600 12px/1.2 system-ui, -apple-system, sans-serif;
  cursor: pointer;
}
.aw-fa-strip-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(125, 211, 252, 0.28);
  background: rgba(16, 28, 48, 0.88);
}
.aw-fa-switch {
  appearance: none;
  border: 1px solid rgba(125, 211, 252, 0.45);
  background: rgba(20, 34, 58, 0.94);
  color: #f0f6fc;
  border-radius: 999px;
  min-width: 58px;
  min-height: 30px;
  padding: 4px 12px;
  font: 700 12px/1 system-ui, -apple-system, sans-serif;
  cursor: pointer;
}
.aw-fa-switch[aria-checked="true"] {
  background: rgba(14, 116, 144, 0.86);
  border-color: #7ee7ff;
  color: #ffffff;
}
.aw-fa-telemetry {
  margin-top: 12px;
  padding: 9px 12px;
  border-radius: 10px;
  border: 1px solid rgba(148, 197, 255, 0.22);
  background: rgba(12, 20, 36, 0.9);
  font: 500 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: #e2e8f0;
  font-variant-numeric: tabular-nums;
}
.aw-fa-hint {
  margin: 10px 0 0;
  font-size: 11px;
  color: #cbd5e1;
}
.aw-fa-status {
  margin: 10px 0 0;
  min-height: 18px;
  font-size: 12px;
  color: #bae6fd;
}
@media (prefers-reduced-motion: reduce) {
  .aw-fa-pill,
  .aw-fa-btn,
  .aw-fa-quick-off {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-fa-pill,
  .aw-fa-quick-off,
  .aw-fa-dialog,
  .aw-fa-btn,
  .aw-fa-close,
  .aw-fa-strip-row,
  .aw-fa-switch,
  .aw-fa-telemetry {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-fa-btn[aria-pressed="true"],
  .aw-fa-switch[aria-checked="true"] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
}
`;

function ensureStyles(doc: Document): void {
  const count = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, count + 1);
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = FLIGHT_AUTOPILOT_CSS;
  (doc.head ?? doc.documentElement ?? doc.body)?.appendChild(style);
}

function releaseStyles(doc: Document): void {
  const count = styleRefCounts.get(doc) ?? 0;
  if (count <= 1) {
    styleRefCounts.delete(doc);
    doc.getElementById(STYLE_ID)?.remove();
  } else {
    styleRefCounts.set(doc, count - 1);
  }
}

function hasOtherOpenDialog(doc: Document | undefined, self: HTMLDialogElement | null): boolean {
  if (!doc || typeof doc.querySelectorAll !== 'function') return false;
  try {
    const dialogs = doc.querySelectorAll('dialog[open]');
    for (let i = 0; i < dialogs.length; i++) {
      if (dialogs[i] !== self) return true;
    }
  } catch {
    // Ignore non-standard fake DOM querySelectorAll implementations.
  }
  return false;
}

function isTargetInsideElement(target: EventTarget | null, el: Element | null): boolean {
  if (!target || !el || typeof el.contains !== 'function') return false;
  try {
    return el.contains(target as Node);
  } catch {
    return false;
  }
}

function ringSamplerKey(spec: RingSpec | undefined): string {
  if (!spec) return 'none';
  return `${spec.name}:${String(spec.seed)}:${spec.circumferenceM}:${spec.widthM}:${spec.ends ?? 'rim'}:${spec.bands ?? 1}:${spec.generator ?? 'ring-v1'}`;
}

function yieldMessage(reason: FlightAutopilotYieldReason): string {
  switch (reason) {
    case 'manual-key':
      return 'Autopilot disengaged — manual flight keys active.';
    case 'pointer-drag':
      return 'Autopilot disengaged — manual camera drag active.';
    case 'escape':
      return 'Autopilot disengaged via Escape.';
    case 'ring-change':
      return 'Autopilot disengaged for new world.';
    case 'stop':
      return 'Autopilot stopped.';
    default:
      return 'Autopilot off — manual control.';
  }
}

/** Attaches the `?flags=flight-autopilot` terrain-following cruise & O'Neill corridor UI controller. */
export function attachFlightAutopilot(
  app: App,
  opts: AttachFlightAutopilotOptions = {},
): FlightAutopilotController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const nowMs = opts.nowMs ?? (() => performance.now());
  const autoStartLoop = opts.autoStartLoop ?? true;

  let stopped = false;
  let open = false;
  let rafId: number | null = null;
  let lastTickMs: number | null = null;
  let activeSpec: RingSpec | undefined = app?.spec;

  let cachedSamplerKey = '';
  let cachedSampler: FlightAutopilotHeightSampler | null = opts.sampleHeightM ?? null;
  let samplerLoadingKey = '';

  let pointerDown = false;
  let pointerStartX = 0;
  let pointerStartY = 0;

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

  const session = createFlightAutopilotSession(undefined, true);

  let hostEl: HTMLDivElement | null = null;
  let pillBtn: HTMLButtonElement | null = null;
  let pillLabelEl: HTMLSpanElement | null = null;
  let quickOffBtn: HTMLButtonElement | null = null;
  let dialogEl: HTMLDialogElement | null = null;
  let stripRowEl: HTMLDivElement | null = null;
  let stripSwitchBtn: HTMLButtonElement | null = null;
  let telemetryEl: HTMLDivElement | null = null;
  let statusEl: HTMLParagraphElement | null = null;
  const modeButtons = new Map<FlightAutopilotPresetId, HTMLButtonElement>();

  const setStatus = (msg: string): void => {
    if (statusEl) statusEl.textContent = msg;
  };

  const ensureHeightSamplerLoaded = (spec: RingSpec | undefined): void => {
    if (!spec || opts.sampleHeightM) return;
    const key = ringSamplerKey(spec);
    if (cachedSampler && cachedSamplerKey === key) return;
    if (samplerLoadingKey === key) return;
    samplerLoadingKey = key;
    void import('@arcward/worldgen')
      .then((wg) => {
        if (stopped || ringSamplerKey(activeSpec) !== key) return;
        const ctx = wg.ringContext(spec);
        cachedSampler = (ts0, s, u) => wg.heightAt(ctx, ts0, s, u);
        cachedSamplerKey = key;
      })
      .catch(() => {
        if (samplerLoadingKey === key) samplerLoadingKey = '';
      });
  };

  const cancelLoop = (): void => {
    if (rafId !== null && win && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(rafId);
    }
    rafId = null;
    lastTickMs = null;
  };

  const syncUi = (): void => {
    const t = buildAutopilotTelemetry(session, activeSpec);
    const meta = getFlightAutopilotPreset(t.preset);

    if (pillBtn) {
      pillBtn.dataset.active = t.active ? 'true' : 'false';
      pillBtn.setAttribute(
        'aria-label',
        `Flight Autopilot: ${meta.shortLabel} (${FLIGHT_AUTOPILOT_HOTKEY_LABEL})`,
      );
    }
    if (pillLabelEl) {
      pillLabelEl.textContent = t.active ? `Autopilot · ${meta.shortLabel}` : 'Autopilot · Off';
    }
    if (quickOffBtn) {
      quickOffBtn.hidden = !t.active;
    }
    for (const [id, btn] of modeButtons) {
      btn.setAttribute('aria-pressed', id === t.preset ? 'true' : 'false');
    }
    if (stripRowEl) {
      stripRowEl.hidden = !t.supportsLandStrip;
    }
    if (stripSwitchBtn) {
      stripSwitchBtn.setAttribute('aria-checked', t.stayOnLandStrip ? 'true' : 'false');
      stripSwitchBtn.textContent = t.stayOnLandStrip ? 'On' : 'Off';
    }
    if (telemetryEl) {
      const guardsText = t.activeGuards.length > 0 ? ` · Guards: ${t.activeGuards.join(', ')}` : '';
      telemetryEl.textContent = t.active
        ? `Mode: ${meta.shortLabel} · AGL ${t.aglM} m · Alt ${t.altitudeM} m · ${t.speedMps} m/s · HDG ${String(t.headingDeg).padStart(3, '0')}°${guardsText}`
        : `Standby · Alt ${t.altitudeM} m · Ready for terrain-following cruise${t.supportsLandStrip ? ' (O’Neill corridor armed)' : ''}`;
    }
  };

  const step = (dtS?: number): FlightAutopilotPose | null => {
    if (stopped || session.preset === 'off' || !activeSpec) return null;
    const pose = stepAutopilotSession(
      session,
      activeSpec,
      dtS ?? 1 / 60,
      cachedSampler,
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
    if (!autoStartLoop || stopped || session.preset === 'off') return;
    if (rafId !== null || !win || typeof win.requestAnimationFrame !== 'function') return;
    lastTickMs = nowMs();
    const tick = (): void => {
      rafId = null;
      if (stopped || session.preset === 'off') return;
      const now = nowMs();
      const dtS =
        lastTickMs !== null ? Math.max(0.004, Math.min(0.1, (now - lastTickMs) / 1000)) : 1 / 60;
      lastTickMs = now;
      step(dtS);
      if (!stopped && (session.preset as FlightAutopilotPresetId) !== 'off') {
        rafId = win.requestAnimationFrame(tick);
      }
    };
    rafId = win.requestAnimationFrame(tick);
  };

  const disengage = (reason: FlightAutopilotYieldReason = 'manual-mode'): void => {
    cancelLoop();
    const wasActive = session.preset !== 'off';
    if (activeSpec) {
      engageAutopilotPreset(session, 'off', activeSpec, readCurrentPose());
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
    if (stopped) return;
    if (preset === 'off') {
      disengage('manual-mode');
      return;
    }
    activeSpec = app?.spec ?? activeSpec;
    if (!activeSpec) return;

    ensureHeightSamplerLoaded(activeSpec);
    const origin = readCurrentPose();
    engageAutopilotPreset(session, preset, activeSpec, origin);
    // Auto-switch to fly mode so terrain-following & orbit guidance runs unhindered.
    app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    const meta = getFlightAutopilotPreset(preset);
    setStatus(`Autopilot engaged: ${meta.label}. Move WASD, arrows, or drag to take over.`);
    syncUi();
    startLoop();
  };

  const setStayOnLandStrip = (next: boolean): void => {
    if (stopped) return;
    session.stayOnLandStrip = Boolean(next);
    setStatus(
      session.stayOnLandStrip
        ? 'O’Neill corridor guard: staying inside habitable land strips.'
        : 'O’Neill corridor guard: free flight across window strips enabled.',
    );
    syncUi();
  };

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    if (open === next) return;
    open = next;
    pillBtn?.setAttribute('aria-expanded', next ? 'true' : 'false');
    if (dialogEl) {
      if (next) {
        syncUi();
        if (typeof dialogEl.showModal === 'function') {
          try {
            if (!dialogEl.open) dialogEl.showModal();
          } catch {
            dialogEl.setAttribute('open', '');
          }
        } else {
          dialogEl.setAttribute('open', '');
        }
      } else {
        if (typeof dialogEl.close === 'function' && dialogEl.open) {
          dialogEl.close();
        } else {
          dialogEl.removeAttribute('open');
        }
        pillBtn?.focus?.();
      }
    }
  };

  // Event handlers
  const onDialogClick = (e: MouseEvent): void => {
    if (e.target === dialogEl) setOpen(false);
  };
  const onDialogCancel = (e: Event): void => {
    e.preventDefault();
    setOpen(false);
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped) return;
    if (e.code === 'Escape') {
      if (open) {
        if (hasOtherOpenDialog(doc, dialogEl)) return;
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        return;
      }
      if (session.preset !== 'off') {
        if (hasOtherOpenDialog(doc, dialogEl)) return;
        e.preventDefault();
        e.stopPropagation();
        disengage('escape');
        return;
      }
    }

    if (isEditableKeyTarget(e, doc)) return;

    if (shouldToggleFlightAutopilotKey(e)) {
      if (isCleanViewActive(doc)) return;
      if (!open && hasOtherOpenDialog(doc, dialogEl)) return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(!open);
      return;
    }

    if (session.preset !== 'off' && isAutopilotManualOverrideKey(e)) {
      disengage('manual-key');
    }
  };

  const onPointerDown = (e: PointerEvent): void => {
    if (stopped || session.preset === 'off') return;
    if (isTargetInsideElement(e.target, hostEl) || isTargetInsideElement(e.target, dialogEl)) {
      return;
    }
    pointerDown = true;
    pointerStartX = e.clientX;
    pointerStartY = e.clientY;
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (stopped || !pointerDown || session.preset === 'off') return;
    if (isPointerDragOverThreshold(e.clientX - pointerStartX, e.clientY - pointerStartY)) {
      pointerDown = false;
      disengage('pointer-drag');
    }
  };

  const clearPointerDrag = (): void => {
    pointerDown = false;
  };

  if (doc?.body && typeof doc.createElement === 'function') {
    ensureStyles(doc);
    const host = doc.createElement('div');
    host.className = 'aw-fa-host';
    host.dataset.flag = 'flight-autopilot';

    const pill = doc.createElement('button');
    pill.type = 'button';
    pill.className = 'aw-fa-pill';
    pill.dataset.active = 'false';
    pill.setAttribute('aria-haspopup', 'dialog');
    pill.setAttribute('aria-expanded', 'false');
    pill.setAttribute('aria-label', `Flight Autopilot: Off (${FLIGHT_AUTOPILOT_HOTKEY_LABEL})`);

    const pLbl = doc.createElement('span');
    pLbl.textContent = 'Autopilot · Off';
    const kbd = doc.createElement('span');
    kbd.className = 'aw-fa-kbd';
    kbd.textContent = FLIGHT_AUTOPILOT_HOTKEY_LABEL;
    pill.append(pLbl, kbd);
    pill.addEventListener('click', () => setOpen(!open));

    const quickOff = doc.createElement('button');
    quickOff.type = 'button';
    quickOff.className = 'aw-fa-quick-off';
    quickOff.textContent = 'Stop';
    quickOff.setAttribute('aria-label', 'Disengage Flight Autopilot');
    quickOff.hidden = true;
    quickOff.addEventListener('click', () => disengage('manual-mode'));

    host.append(pill, quickOff);

    const dialog = doc.createElement('dialog');
    dialog.className = 'aw-fa-dialog';
    dialog.setAttribute('aria-label', 'Flight Autopilot & O’Neill Corridor Guidance');

    const head = doc.createElement('div');
    head.className = 'aw-fa-head';
    const headLeft = doc.createElement('div');
    const title = doc.createElement('h2');
    title.className = 'aw-fa-title';
    title.textContent = 'Flight Autopilot';
    const sub = doc.createElement('p');
    sub.className = 'aw-fa-sub';
    sub.textContent = `Terrain-following cruise, orbit loiter & corridor safety (${FLIGHT_AUTOPILOT_HOTKEY_LABEL})`;
    headLeft.append(title, sub);

    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-fa-close';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => setOpen(false));
    head.append(headLeft, closeBtn);

    const modesGrid = doc.createElement('div');
    modesGrid.className = 'aw-fa-modes';
    modesGrid.setAttribute('role', 'group');
    modesGrid.setAttribute('aria-label', 'Autopilot flight modes');

    for (const preset of FLIGHT_AUTOPILOT_PRESETS) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-fa-btn';
      btn.dataset.preset = preset.id;
      btn.setAttribute('aria-pressed', preset.id === 'off' ? 'true' : 'false');

      const nameSpan = doc.createElement('span');
      nameSpan.textContent = preset.label;
      const descSpan = doc.createElement('span');
      descSpan.className = 'aw-fa-btn-desc';
      descSpan.textContent = preset.description;
      btn.append(nameSpan, descSpan);

      btn.addEventListener('click', () => setPreset(preset.id));
      modeButtons.set(preset.id, btn);
      modesGrid.appendChild(btn);
    }

    const stripRow = doc.createElement('div');
    stripRow.className = 'aw-fa-strip-row';
    const stripMeta = doc.createElement('div');
    const stripTitle = doc.createElement('div');
    stripTitle.textContent = 'Stay on Land Strip';
    stripTitle.style.fontWeight = '600';
    stripTitle.style.fontSize = '13px';
    const stripDesc = doc.createElement('div');
    stripDesc.className = 'aw-fa-btn-desc';
    stripDesc.textContent =
      'Keeps O’Neill Option B flights inside habitable land strips away from glass window bands';
    stripMeta.append(stripTitle, stripDesc);

    const stripSwitch = doc.createElement('button');
    stripSwitch.type = 'button';
    stripSwitch.className = 'aw-fa-switch';
    stripSwitch.setAttribute('role', 'switch');
    stripSwitch.setAttribute('aria-label', 'Stay on Land Strip');
    stripSwitch.setAttribute('aria-checked', 'true');
    stripSwitch.textContent = 'On';
    stripSwitch.addEventListener('click', () => setStayOnLandStrip(!session.stayOnLandStrip));
    stripRow.append(stripMeta, stripSwitch);

    const telemetryBox = doc.createElement('div');
    telemetryBox.className = 'aw-fa-telemetry';
    telemetryBox.textContent = 'Standby';

    const hint = doc.createElement('p');
    hint.className = 'aw-fa-hint';
    hint.textContent =
      'Engaging switches to Fly mode automatically. Press WASD, arrows, Escape, or drag the view at any moment for instant manual control.';

    const status = doc.createElement('p');
    status.className = 'aw-fa-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.textContent = 'Autopilot ready.';

    dialog.append(head, modesGrid, stripRow, telemetryBox, hint, status);
    dialog.addEventListener('click', onDialogClick);
    dialog.addEventListener('cancel', onDialogCancel);

    doc.body.append(host, dialog);
    hostEl = host;
    pillBtn = pill;
    pillLabelEl = pLbl;
    quickOffBtn = quickOff;
    dialogEl = dialog;
    stripRowEl = stripRow;
    stripSwitchBtn = stripSwitch;
    telemetryEl = telemetryBox;
    statusEl = status;
  }

  win?.addEventListener?.('keydown', onKeyDown, true);
  win?.addEventListener?.('pointerdown', onPointerDown, true);
  win?.addEventListener?.('pointermove', onPointerMove, true);
  win?.addEventListener?.('pointerup', clearPointerDrag, true);
  win?.addEventListener?.('pointercancel', clearPointerDrag, true);

  const unsubRing = app.onRingChange?.((update: AppRingUpdate) => {
    if (stopped) return;
    activeSpec = update.spec;
    if (!opts.sampleHeightM) {
      cachedSampler = null;
      cachedSamplerKey = '';
      samplerLoadingKey = '';
    }
    if (session.preset !== 'off') {
      disengage('ring-change');
    } else {
      syncUi();
    }
  });

  syncUi();

  return {
    get open() {
      return open;
    },
    get active() {
      return session.preset !== 'off';
    },
    get preset() {
      return session.preset;
    },
    get stayOnLandStrip() {
      return session.stayOnLandStrip;
    },
    setOpen,
    setPreset,
    setStayOnLandStrip,
    disengage,
    step,
    telemetry: () => buildAutopilotTelemetry(session, activeSpec),
    stop() {
      if (stopped) return;
      stopped = true;
      cancelLoop();
      clearPointerDrag();
      session.preset = 'off';
      session.speedMps = 0;
      session.orbitTarget = null;
      win?.removeEventListener?.('keydown', onKeyDown, true);
      win?.removeEventListener?.('pointerdown', onPointerDown, true);
      win?.removeEventListener?.('pointermove', onPointerMove, true);
      win?.removeEventListener?.('pointerup', clearPointerDrag, true);
      win?.removeEventListener?.('pointercancel', clearPointerDrag, true);
      unsubRing?.();
      if (dialogEl) {
        dialogEl.removeEventListener('click', onDialogClick);
        dialogEl.removeEventListener('cancel', onDialogCancel);
        if (typeof dialogEl.close === 'function' && dialogEl.open) {
          dialogEl.close();
        }
        dialogEl.remove();
        dialogEl = null;
      }
      if (hostEl) {
        hostEl.remove();
        hostEl = null;
      }
      modeButtons.clear();
      if (doc) releaseStyles(doc);
    },
  };
}
