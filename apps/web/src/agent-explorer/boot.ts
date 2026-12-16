// Lazy-loaded `?flags=agent-explorer` controller & WCAG 2.2 AA Perception HUD:
// Spawns 1-3 autonomous in-world AI Explorer companions (`Scout`, `Surveyor`, `Glider`)
// powered by `@arcward/sim` `agent-api`, streams their poses to `ExplorerAvatarsPass`
// (`arcward:explorer-avatars`), renders a live pure-CPU 17×17 Perception Lens `<canvas>`,
// displays the last 3 deterministic reasoning ticks, and offers solo-only Jump-to-Agent &
// Ride-Along Camera (strictly disabled on `/w/` shared worlds per AG3).
import type { RingPos, RingSpec } from '@arcward/core';
import type { App, AppRingUpdate } from '../app.ts';
import { buildExplorerDrawer, createEmptyHudRefs, renderExplorerHud } from './boot/drawer.ts';
import {
  isSharedWorldPath,
  readPlayerPos,
  safeCall,
  safeRingKey,
  shouldToggleAgentExplorerKey,
} from './boot/guards.ts';
import { mountAgentExplorerRoot, releaseStyles, writeClipboardText } from './boot/hud.ts';
import { attachAgentExplorerListeners, computeRideAlongTeleport } from './boot/input.ts';
import {
  AGENT_EXPLORER_STATUS_EVENT,
  AGENT_EXPLORER_TICK_MS,
  type AgentExplorerController,
  type AttachAgentExplorerOptions,
  EXPLORER_AVATARS_EVENT,
  MAX_AGENT_TICK_MS,
} from './boot/types.ts';
import { type AgentExplorerEngine, createAgentExplorerEngine } from './engine.ts';
import {
  buildAgentExplorerLogText,
  buildMcpMissionPrompt,
  DEFAULT_AGENT_PERSONA_ID,
  getAgentPersona,
} from './personas.ts';
import { type AgentWorldSignalsState, createEmptyWorldSignalsState } from './signals.ts';
import type {
  AgentExplorerGoal,
  AgentExplorerPersonaId,
  AgentExplorerPresetId,
  AgentExplorerSnapshot,
  ExplorerAvatarsBridgeDetail,
} from './types.ts';

export { AGENT_EXPLORER_CSS } from './boot/hud.ts';
export {
  AGENT_EXPLORER_STATUS_EVENT,
  AGENT_EXPLORER_TICK_MS,
  type AgentExplorerController,
  type AttachAgentExplorerOptions,
  EXPLORER_AVATARS_EVENT,
  isSharedWorldPath,
  shouldToggleAgentExplorerKey,
};

export function attachAgentExplorer(
  app: App,
  opts: AttachAgentExplorerOptions = {},
): AgentExplorerController {
  const safeOpts: AttachAgentExplorerOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const rawTickMs = safeOpts.tickMs;
  const tickMs =
    typeof rawTickMs === 'number' && Number.isFinite(rawTickMs)
      ? Math.max(40, Math.min(MAX_AGENT_TICK_MS, Math.floor(rawTickMs)))
      : AGENT_EXPLORER_TICK_MS;
  const autoStartLoop = safeOpts.autoStartLoop ?? true;

  const initialPathname =
    typeof safeOpts.pathname === 'string'
      ? safeOpts.pathname
      : typeof win?.location?.pathname === 'string'
        ? win.location.pathname
        : '/r/';
  let sharedWorld = isSharedWorldPath(initialPathname);
  let activeSpec: RingSpec | undefined = app?.spec;
  let activeRingKey = activeSpec ? safeRingKey(activeSpec) : 'ring-unknown';
  let open = Boolean(safeOpts.initialOpen);
  let activePersonaId: AgentExplorerPersonaId = DEFAULT_AGENT_PERSONA_ID;
  let rideAlongId: string | null = null;
  let lastRideCamPos: RingPos | null = null;
  let copyResetTimer: ReturnType<Window['setTimeout']> | null = null;
  let fallbackSignals: AgentWorldSignalsState = createEmptyWorldSignalsState();
  let stopped = false;

  const engine: AgentExplorerEngine | null =
    safeOpts.engine ??
    (activeSpec
      ? createAgentExplorerEngine({
          spec: activeSpec,
          originPos: readPlayerPos(app),
        })
      : null);

  function dispatchAvatars(clear = false): void {
    if (!doc || typeof doc.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') {
      return;
    }
    const detail: ExplorerAvatarsBridgeDetail = engine
      ? engine.toAvatarsBridgeDetail(activeRingKey, { hideAgents: false, clear })
      : { ringKey: activeRingKey, hideAgents: false, clear: true, avatars: [] };
    safeCall(() =>
      doc.dispatchEvent(
        new CustomEvent<ExplorerAvatarsBridgeDetail>(EXPLORER_AVATARS_EVENT, { detail }),
      ),
    );
  }

  function dispatchStatus(): void {
    if (!doc || typeof doc.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') {
      return;
    }
    doc.dispatchEvent(
      new CustomEvent(AGENT_EXPLORER_STATUS_EVENT, {
        detail: {
          open,
          count: engine?.count ?? 0,
          selectedId: engine?.selectedId ?? null,
          activePersonaId,
          rideAlongId,
          sharedWorld,
        },
      }),
    );
  }

  function sendTeleportTo(snap: AgentExplorerSnapshot, smooth = false): boolean {
    const camPos = computeRideAlongTeleport(
      app,
      win,
      activeSpec,
      sharedWorld,
      snap,
      smooth,
      lastRideCamPos,
    );
    if (!camPos) return false;
    lastRideCamPos = camPos;
    return true;
  }

  const refs = createEmptyHudRefs();

  function renderHud(): void {
    renderExplorerHud({
      doc,
      refs,
      engine,
      controller,
      app,
      open,
      sharedWorld,
      activeSpec,
      activePersonaId,
      rideAlongId,
      fallbackSignals,
    });
  }

  function setCopyStatus(message: string): void {
    const el = refs.copyStatusEl;
    if (!el) return;
    el.textContent = message;
    if (copyResetTimer !== null && typeof win?.clearTimeout === 'function') {
      win.clearTimeout(copyResetTimer);
      copyResetTimer = null;
    }
    if (message && typeof win?.setTimeout === 'function') {
      copyResetTimer = win.setTimeout(() => {
        copyResetTimer = null;
        if (!stopped && refs.copyStatusEl) refs.copyStatusEl.textContent = '';
      }, 2500);
    }
  }

  const controller: AgentExplorerController = {
    get open(): boolean {
      return open;
    },
    get rideAlongId(): string | null {
      return rideAlongId;
    },
    get count(): number {
      return engine?.count ?? 0;
    },
    get isSharedWorld(): boolean {
      return sharedWorld;
    },
    get activePersonaId(): AgentExplorerPersonaId {
      return engine?.selectedSnapshot()?.personaId ?? activePersonaId;
    },

    setOpen(next: boolean): void {
      if (stopped) return;
      open = Boolean(next);
      if (open) {
        app.exitPointerLock?.();
      }
      renderHud();
      dispatchStatus();
    },

    spawn(presetId: AgentExplorerPresetId): AgentExplorerSnapshot | null {
      if (stopped || !engine) return null;
      const snap = engine.spawn(presetId, readPlayerPos(app), activePersonaId);
      if (!snap) return null;
      dispatchAvatars(false);
      renderHud();
      dispatchStatus();
      return snap;
    },

    dismiss(id: string): boolean {
      if (stopped || !engine) return false;
      const ok = engine.dismiss(id);
      if (!ok) return false;
      if (rideAlongId === id) {
        rideAlongId = null;
        lastRideCamPos = null;
      }
      dispatchAvatars(engine.count === 0);
      renderHud();
      dispatchStatus();
      return true;
    },

    select(id: string | null): void {
      if (stopped || !engine) return;
      engine.select(id);
      const sel = engine.selectedSnapshot();
      if (sel) activePersonaId = sel.personaId;
      renderHud();
      dispatchStatus();
    },

    setGoal(id: string, goal: AgentExplorerGoal): boolean {
      if (stopped || !engine) return false;
      const ok = engine.setGoal(id, goal, readPlayerPos(app));
      if (!ok) return false;
      renderHud();
      dispatchStatus();
      return true;
    },

    startScenicCircuit(): AgentExplorerSnapshot | null {
      if (stopped || !engine) return null;
      const snap = engine.startScenicCircuit(engine.selectedId, readPlayerPos(app));
      if (!snap) return null;
      dispatchAvatars(false);
      renderHud();
      dispatchStatus();
      return snap;
    },

    setPersona(id: string | null, personaId: AgentExplorerPersonaId): boolean {
      if (stopped) return false;
      const persona = getAgentPersona(personaId);
      activePersonaId = persona.id;
      if (id !== null) {
        if (!engine) return false;
        const ok = engine.setPersona(id, persona.id, readPlayerPos(app));
        if (!ok) return false;
      } else if (engine) {
        const sel = engine.selectedSnapshot();
        if (sel) {
          engine.setPersona(sel.id, persona.id, readPlayerPos(app));
        }
      }
      renderHud();
      dispatchStatus();
      return true;
    },

    setPaused(id: string, paused: boolean): boolean {
      if (stopped || !engine) return false;
      const ok = engine.setPaused(id, paused);
      if (!ok) return false;
      renderHud();
      dispatchStatus();
      return true;
    },

    jumpToAgent(id: string): boolean {
      if (stopped || !engine || sharedWorld) return false;
      const snap = engine.snapshots().find((s) => s.id === id);
      if (!snap) return false;
      return sendTeleportTo(snap, false);
    },

    setRideAlong(id: string | null): boolean {
      if (stopped) return false;
      if (id === null) {
        rideAlongId = null;
        lastRideCamPos = null;
        renderHud();
        dispatchStatus();
        return true;
      }
      if (sharedWorld || !engine || !app.sim) return false;
      const snap = engine.snapshots().find((s) => s.id === id);
      if (!snap) return false;
      rideAlongId = id;
      lastRideCamPos = null;
      sendTeleportTo(snap, false);
      renderHud();
      dispatchStatus();
      return true;
    },

    getMcpMissionPrompt(): string {
      const sel = engine?.selectedSnapshot() ?? null;
      return buildMcpMissionPrompt({
        ringKey: activeRingKey,
        spec: activeSpec,
        personaId: sel?.personaId ?? activePersonaId,
        snapshot: sel,
        fallbackPos: readPlayerPos(app),
      });
    },

    async copyMcpMissionPrompt(): Promise<boolean> {
      if (stopped) return false;
      const prompt = controller.getMcpMissionPrompt();
      const copied = await writeClipboardText(prompt, safeOpts, win, doc);
      if (stopped) return false;
      setCopyStatus(copied ? 'Copied MCP mission prompt' : 'Copy unavailable in this browser');
      return copied;
    },

    getAgentLogText(): string {
      const sel = engine?.selectedSnapshot() ?? null;
      return buildAgentExplorerLogText({
        ringKey: activeRingKey,
        spec: activeSpec,
        personaId: sel?.personaId ?? activePersonaId,
        snapshot: sel,
      });
    },

    async copyAgentLog(): Promise<boolean> {
      if (stopped) return false;
      const logText = controller.getAgentLogText();
      const copied = await writeClipboardText(logText, safeOpts, win, doc);
      if (stopped) return false;
      setCopyStatus(copied ? 'Copied agent log' : 'Copy unavailable in this browser');
      return copied;
    },

    worldSignals(): AgentWorldSignalsState {
      return engine?.worldSignals() ?? { ...fallbackSignals };
    },

    step(dtS = tickMs / 1000): void {
      if (stopped || !engine || engine.count === 0) return;
      engine.step(dtS, readPlayerPos(app));
      dispatchAvatars(false);
      if (rideAlongId && !sharedWorld) {
        const riding = engine.snapshots().find((s) => s.id === rideAlongId);
        if (riding) sendTeleportTo(riding, true);
        else {
          rideAlongId = null;
          lastRideCamPos = null;
        }
      }
      if (open) renderHud();
    },

    snapshots(): AgentExplorerSnapshot[] {
      return engine?.snapshots() ?? [];
    },

    stop(): void {
      if (stopped) return;
      stopped = true;
      rideAlongId = null;
      lastRideCamPos = null;
      if (copyResetTimer !== null && typeof win?.clearTimeout === 'function') {
        safeCall(() => win.clearTimeout(copyResetTimer as ReturnType<Window['setTimeout']>));
        copyResetTimer = null;
      }
      if (timerId !== null && win && typeof win.clearInterval === 'function') {
        safeCall(() => win.clearInterval(timerId));
      }
      unsubInput();
      safeCall(unsubRing);
      safeCall(() => engine?.dismissAll());
      dispatchAvatars(true);
      safeCall(() => refs.root?.remove());
      refs.root = null;
      refs.circuitBtn = null;
      refs.circuitBar = null;
      refs.circuitStatusEl = null;
      refs.copyStatusEl = null;
      if (doc) safeCall(() => releaseStyles(doc));
    },
  };

  if (doc?.body) {
    const drawerEl = buildExplorerDrawer(
      doc,
      refs,
      controller,
      engine,
      activePersonaId,
      sharedWorld,
      () => open,
      () => rideAlongId,
    );
    mountAgentExplorerRoot(doc, refs, drawerEl, open, () => {
      controller.setOpen(!open);
    });
  }

  const unsubInput = attachAgentExplorerListeners({
    app,
    doc,
    win,
    controller,
    engine,
    isStopped: () => stopped,
    isOpen: () => open,
    getRideAlongId: () => rideAlongId,
    getActiveSpec: () => activeSpec,
    getPillBtn: () => refs.pillBtn,
    getRoot: () => refs.root,
    getFallbackSignals: () => fallbackSignals,
    setFallbackSignals: (next) => {
      fallbackSignals = next;
    },
    renderHud,
    dispatchStatus,
  });

  let unsubRing: (() => void) | undefined;
  try {
    unsubRing = app?.onRingChange?.((next: AppRingUpdate) => {
      if (stopped) return;
      activeSpec = next?.spec;
      activeRingKey = activeSpec ? safeRingKey(activeSpec) : 'ring-unknown';
      sharedWorld = isSharedWorldPath(
        typeof win?.location?.pathname === 'string' ? win.location.pathname : initialPathname,
      );
      rideAlongId = null;
      lastRideCamPos = null;
      fallbackSignals = createEmptyWorldSignalsState();
      dispatchAvatars(true);
      if (activeSpec) {
        engine?.setRing(activeSpec, next.spawn);
      }
      renderHud();
      dispatchStatus();
    });
  } catch {
    unsubRing = undefined;
  }

  const timerId =
    autoStartLoop && win && typeof win.setInterval === 'function'
      ? win.setInterval(() => {
          if (stopped || doc?.visibilityState === 'hidden') return;
          controller.step(tickMs / 1000);
        }, tickMs)
      : null;

  renderHud();
  dispatchStatus();
  return controller;
}
