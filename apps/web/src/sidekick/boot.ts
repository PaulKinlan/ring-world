// Main-thread lazy integration for `?flags=sidekick` (Design 39, #4881).
// Wires voice/text -> direct commands or sim-ref-resolver -> safe context card -> optional
// sidekickCapture -> on-device brain -> sim sidekick tasks -> render drone & HUD + WebMCP tools.
import { buildSearchIndex, createToolSearch, validateArgs } from '@arcward/capabilities';
import type {
  MainToSim,
  ResolvedSidekickRef,
  SidekickBehaviour,
  SidekickEvent,
  SidekickRef,
  SidekickState,
  SidekickTask,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { allFlags, type FeatureFlag, flagsOn } from '../skeleton/flags.ts';
import { createOnDeviceBrain } from './brain/index.ts';
import type { BrainToolSet, SidekickBrain, SidekickPlanImage, ToolCall } from './brain/types.ts';
import {
  collectCandidateRefs,
  type ModelContextRegisterLike,
  projectCardRefs,
  projectSidekickRenderState,
  registerSidekickWebMcp,
  resolveSidekickModelContext,
  SIDEKICK_CAPABILITIES,
  SIDEKICK_TERRAFORM_PACK,
  type SidekickCapabilityContext,
} from './capabilities.ts';
import { type CardInput, createContextCardBuilder } from './context/index.ts';
import { mountSidekickUi } from './ui-mount.ts';

export { buildOwner } from './viewer.ts';

interface SimWorkerLike {
  postMessage(message: unknown): void;
}

export interface SidekickBootOptions {
  /** Authenticated private owner id (defaults to a session-local id on private `/r/` worlds). */
  readonly ownerId?: string;
  /** Optional raw sim worker handle for posting trusted `__arcwardSidekickSession` sideband binds. */
  readonly simWorker?: SimWorkerLike | null;
  /** Optional host element for the right-hand play rail (defaults to `document.body`). */
  readonly root?: HTMLElement;
  /** Optional injected brain (used by tests to mock on-device Prompt API inference). */
  readonly brain?: SidekickBrain;
  /** Optional WebMCP `navigator.modelContext` override (for tests). */
  readonly modelContext?: ModelContextRegisterLike | null;
  /** Enable solo per-plan render capture (`captureForSidekick`, default `true`). */
  readonly enableCapture?: boolean;
  /** Timeout ms for `resolveRefs` round-trip (default `1500`). */
  readonly resolveTimeoutMs?: number;
  /** Timeout ms for `captureForSidekick` round-trip (default `1200`). */
  readonly captureTimeoutMs?: number;
  /** Optional reduced-motion override for render state projections. */
  readonly reducedMotion?: boolean;
  /** Optional registered flag list override (defaults to `allFlags()`). */
  readonly registeredFlags?: readonly FeatureFlag[];
  /** Optional hook notified when a handoff preference toggle is requested in the HUD. */
  readonly onHandoffChange?: (enabled: boolean) => void;
}

export interface SidekickController {
  readonly active: boolean;
  readonly ownerId: string | null;
  readonly sidekick: string | null;
  submitCommand(text: string): Promise<readonly ToolCall[]>;
  recall(): void;
  undo(taskId?: string): string | null;
  getState(): SidekickState | null;
  getPanelElement(): HTMLDialogElement | null;
  getOpenerButton(): HTMLButtonElement | null;
  stop(): void;
}

function createNoopController(): SidekickController {
  return {
    active: false,
    ownerId: null,
    sidekick: null,
    async submitCommand() {
      return [];
    },
    recall() {},
    undo: () => null,
    getState: () => null,
    getPanelElement: () => null,
    getOpenerButton: () => null,
    stop() {},
  };
}

function isReducedMotionPreferred(override?: boolean): boolean {
  if (typeof override === 'boolean') return override;
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/** Attaches the full `?flags=sidekick` main-thread integration to a running `App` (#4881). */
export function attachSidekick(app: App, options: SidekickBootOptions = {}): SidekickController {
  if (!app.flags.includes('sidekick')) return createNoopController();

  const sharedWorld = app.address?.shared === true;
  const suppliedOwner = typeof options.ownerId === 'string' ? options.ownerId.trim() : '';
  // Shared `/w/` worlds fail closed without an explicit authenticated owner id.
  if (sharedWorld && !suppliedOwner) return createNoopController();
  const ownerId = suppliedOwner || `local-${crypto.randomUUID().slice(0, 8)}`;
  const sidekick = `${ownerId}:1`;

  const simWorker = options.simWorker ?? null;
  const resolveTimeoutMs = options.resolveTimeoutMs ?? 1_500;
  const captureTimeoutMs = options.captureTimeoutMs ?? 1_200;
  // The address can change in place. Never request shared pixels or pass a late
  // solo reply to a shared plan, even with a custom brain (#6854).
  const isSharedWorld = () => sharedWorld || app.address.shared === true;
  // Resolve sidekick-build through the single flag registry (`allFlags`/`flagsOn`) so an
  // unregistered bare URL token cannot activate a hidden feature before #7205/#7249 registers it.
  const hasSidekickBuild = () =>
    flagsOn(app.flags, options.registeredFlags ?? allFlags()).some(
      (flag) => flag.name === 'sidekick-build',
    );
  const enableCapture = options.enableCapture !== false;
  const reducedMotion = isReducedMotionPreferred(options.reducedMotion);

  let disposed = false;
  let seq = 0;
  let activePlanAbort: AbortController | null = null;
  let lastReply = '';
  let lastEvent: SidekickEvent | undefined;
  let undoableTask: SidekickTask | undefined;
  let currentSpec = app.spec;
  const sentTasks = new Map<string, SidekickTask>();
  let liveState: SidekickState = {
    ownerId,
    sidekick,
    pose: { pos: { ts0: 0, s: 0, u: 0, h: 0 }, look: { yaw: 0, pitch: 0 } },
    mode: 'walk',
    queue: [],
    status: 'idle',
  };

  const pendingRefs = new Map<
    number,
    { resolve(refs: readonly ResolvedSidekickRef[]): void; timer: ReturnType<typeof setTimeout> }
  >();
  const pendingCaptures = new Map<
    number,
    { resolve(image: SidekickPlanImage | null): void; timer: ReturnType<typeof setTimeout> }
  >();

  const cardBuilder = createContextCardBuilder();
  const searchTools = createToolSearch(buildSearchIndex(SIDEKICK_CAPABILITIES), {
    event: (name) => obs.event(name, { ok: false }),
  });
  const brain = options.brain ?? createOnDeviceBrain();
  const ownsBrain = !options.brain;

  function sendSim(msg: MainToSim): void {
    if (disposed || !app.sim) return;
    try {
      app.sim.send(msg);
    } catch (err) {
      obs.error(err, { kind: 'sidekick.sim.send' });
    }
  }

  function postTrustedSession(boundOwnerId: string | null): void {
    if (!simWorker) return;
    try {
      simWorker.postMessage({
        __arcwardSidekickSession: true,
        ownerId: boundOwnerId,
        ...(boundOwnerId ? { sidekick } : {}),
      });
    } catch {
      // Ignore torn-down worker scopes.
    }
  }

  function nextId(prefix: string): string {
    seq += 1;
    return `${prefix}-${seq}`;
  }

  function syncHud(): void {
    ui.updatePanel({
      state: {
        ownerId: liveState.ownerId,
        sidekick: liveState.sidekick,
        mode: liveState.mode,
        queue: liveState.queue,
        status: liveState.status,
      },
      event: lastEvent,
      lastReply,
      undoableTask,
      handoff: { available: !sharedWorld && Boolean(options.onHandoffChange), enabled: false },
    });
  }

  function dispatchTask(behaviour: SidekickBehaviour, commandId?: string): string | null {
    if (disposed) return null;
    const cmdId = commandId ?? nextId('cmd');
    const taskId = nextId('task');
    const task: SidekickTask = {
      id: taskId,
      commandId: cmdId,
      ownerId,
      sidekick,
      behaviour,
    };
    sentTasks.set(taskId, task);
    if (sentTasks.size > 64) {
      const oldest = sentTasks.keys().next().value;
      if (oldest) sentTasks.delete(oldest);
    }
    sendSim({ v: 1, type: 'sidekickTask', task });
    return taskId;
  }

  function recall(): boolean {
    if (disposed) return false;
    activePlanAbort?.abort();
    activePlanAbort = null;
    sendSim({ v: 1, type: 'sidekickRecall', ownerId, sidekick });
    return true;
  }

  function undo(requestedTaskId?: string): string | null {
    if (disposed) return null;
    const taskId = requestedTaskId ?? undoableTask?.id;
    if (!taskId) return null;
    activePlanAbort?.abort();
    activePlanAbort = null;
    sendSim({ v: 1, type: 'sidekickUndo', ownerId, sidekick, taskId });
    if (undoableTask?.id === taskId) {
      undoableTask = undefined;
      syncHud();
    }
    return taskId;
  }

  const capCtx: SidekickCapabilityContext = {
    ownerId,
    sidekick,
    dispatchTask,
    recall,
    undo,
  };
  const capByName = new Map(SIDEKICK_CAPABILITIES.map((c) => [c.name, c]));

  postTrustedSession(ownerId);
  sendSim({ v: 1, type: 'sidekickSpawn', ownerId, sidekick });

  const ui = mountSidekickUi({
    root: options.root,
    flags: app.flags,
    ownerId,
    sidekick,
    initialState: {
      ownerId: liveState.ownerId,
      sidekick: liveState.sidekick,
      mode: liveState.mode,
      queue: liveState.queue,
      status: liveState.status,
    },
    handoffAvailable: !sharedWorld && Boolean(options.onHandoffChange),
    nextCommandId: () => nextId('cmd'),
    lastEditTaskId: () => undoableTask?.id,
    onSubmitText: (text) => {
      void submitCommand(text);
    },
    onDirectSend: (message) => {
      if (message.type === 'sidekickRecall') {
        recall();
      } else if (message.type === 'sidekickUndo') {
        undo(message.taskId);
      } else {
        sentTasks.set(message.task.id, message.task);
        sendSim(message);
      }
    },
    onRecall: () => {
      recall();
    },
    onUndo: (taskId) => {
      undo(taskId);
    },
    onHandoffChange: (enabled) => {
      options.onHandoffChange?.(enabled);
    },
  });

  const unsubs: Array<() => void> = [];
  if (app.sim) {
    unsubs.push(
      app.sim.on('refsResolved', (m) => {
        if (disposed || m.ownerId !== ownerId || m.sidekick !== sidekick) return;
        const entry = pendingRefs.get(m.id);
        if (!entry) return;
        pendingRefs.delete(m.id);
        clearTimeout(entry.timer);
        entry.resolve(m.refs);
      }),
    );
    unsubs.push(
      app.sim.on('sidekickState', (m) => {
        if (disposed || m.ownerId !== ownerId || m.sidekick !== sidekick) return;
        liveState = m;
        syncHud();
        try {
          app.render?.send({
            v: 1,
            type: 'setSidekickState',
            state: projectSidekickRenderState(m, reducedMotion),
          });
        } catch {
          // Ignore closed render channel during shutdown.
        }
      }),
    );
    unsubs.push(
      app.sim.on('sidekickEvent', (m) => {
        if (disposed || m.ownerId !== ownerId || m.sidekick !== sidekick) return;
        lastEvent = m;
        if (m.event === 'done') {
          const completed = sentTasks.get(m.taskId);
          if (
            completed &&
            (completed.behaviour.kind === 'terraform' || completed.behaviour.kind === 'dig_down')
          ) {
            undoableTask = completed;
          }
        }
        syncHud();
      }),
    );
  }

  if (app.render) {
    unsubs.push(
      app.render.on('sidekickCapture', (m) => {
        if (disposed) return;
        const entry = pendingCaptures.get(m.id);
        if (!entry) return;
        pendingCaptures.delete(m.id);
        clearTimeout(entry.timer);
        entry.resolve({
          webp: m.webp,
          mimeType: 'image/webp',
        });
      }),
    );
  }

  if (app.onRingChange) {
    unsubs.push(
      app.onRingChange((next) => {
        if (disposed) return;
        currentSpec = next.spec;
        activePlanAbort?.abort();
        activePlanAbort = null;
        undoableTask = undefined;
        lastEvent = undefined;
        sentTasks.clear();
        liveState = { ...liveState, queue: [], status: 'idle' };
        syncHud();
        try {
          app.render?.send({ v: 1, type: 'setSidekickState', state: null });
        } catch {
          // Ignore closed render channel.
        }
        postTrustedSession(ownerId);
        sendSim({ v: 1, type: 'sidekickSpawn', ownerId, sidekick });
      }),
    );
  }

  const unregisterWebMcp = registerSidekickWebMcp(
    resolveSidekickModelContext(app.flags, options.modelContext),
    capCtx,
    (err, tool) => obs.error(err, { kind: 'sidekick.webmcp.register', tool }),
  );

  function requestRefs(
    refs: readonly SidekickRef[],
    signal: AbortSignal,
  ): Promise<readonly ResolvedSidekickRef[]> {
    if (disposed || !app.sim || signal.aborted) return Promise.resolve([]);
    const id = ++seq;
    return new Promise((resolve) => {
      const finish = (result: readonly ResolvedSidekickRef[]) => {
        const entry = pendingRefs.get(id);
        if (entry) {
          pendingRefs.delete(id);
          clearTimeout(entry.timer);
        }
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      };
      const onAbort = () => finish([]);
      const timer = setTimeout(() => finish([]), resolveTimeoutMs);
      pendingRefs.set(id, { resolve: finish, timer });
      signal.addEventListener('abort', onAbort, { once: true });
      sendSim({ v: 1, type: 'resolveRefs', ownerId, sidekick, id, refs });
    });
  }

  function requestCapture(signal: AbortSignal): Promise<SidekickPlanImage | null> {
    if (disposed || !enableCapture || isSharedWorld() || !app.render || signal.aborted)
      return Promise.resolve(null);
    const id = ++seq;
    return new Promise((resolve) => {
      const finish = (image: SidekickPlanImage | null) => {
        const entry = pendingCaptures.get(id);
        if (entry) {
          pendingCaptures.delete(id);
          clearTimeout(entry.timer);
        }
        signal.removeEventListener('abort', onAbort);
        resolve(image);
      };
      const onAbort = () => finish(null);
      const timer = setTimeout(() => finish(null), captureTimeoutMs);
      pendingCaptures.set(id, { resolve: finish, timer });
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        app.render?.send({
          v: 1,
          type: 'captureForSidekick',
          id,
          maxDim: 384,
          hideAuthoredBy: 'none',
        });
      } catch {
        finish(null);
      }
    });
  }

  function buildCard(resolvedRefs: readonly ResolvedSidekickRef[]): string {
    const view = app.readCurrentView?.();
    const yawDeg = view ? Math.round((view.look[0] * 180) / Math.PI) : 0;
    const clampedYaw = Math.max(-360, Math.min(360, Number.isFinite(yawDeg) ? yawDeg : 0));
    const input: CardInput = {
      pose: {
        ringKey: currentSpec ? ringKey(currentSpec) : app.address.ring || 'ring',
        mode: view?.mode ?? 'walk',
        yawDeg: clampedYaw,
      },
      sidekick: {
        ownerId: liveState.ownerId,
        sidekick: liveState.sidekick,
        mode: liveState.mode,
        status: liveState.status,
      },
      refs: projectCardRefs(resolvedRefs, hasSidekickBuild()),
      perception: [],
      packs: { digHeld: true },
    };
    return cardBuilder(input);
  }

  async function submitCommand(rawText: string): Promise<readonly ToolCall[]> {
    if (disposed) return [];
    const text = rawText.trim();
    if (!text) return [];

    if (ui.handleDirectCommand(text)) return [];

    activePlanAbort?.abort();
    const controller = new AbortController();
    activePlanAbort = controller;
    const { signal } = controller;
    const commandId = nextId('cmd');

    try {
      const candidateRefs = collectCandidateRefs(text, { includeSelected: hasSidekickBuild() });
      const [resolvedRefs, image] = await Promise.all([
        requestRefs(candidateRefs, signal),
        requestCapture(signal),
      ]);
      if (disposed || signal.aborted) return [];

      const card = buildCard(resolvedRefs);
      const toolSet: BrainToolSet = {
        ownerId,
        sidekick,
        capabilities: SIDEKICK_CAPABILITIES,
        contextPack: SIDEKICK_TERRAFORM_PACK,
        sharedWorld: isSharedWorld(),
        search: searchTools,
        validateArgs,
      };
      const calls = await brain.plan(
        { kind: 'command', ownerId, sidekick, commandId, text },
        card,
        toolSet,
        toolSet.sharedWorld ? null : image,
        { signal },
      );
      if (disposed || signal.aborted) return [];

      for (const call of calls) {
        if (call.ownerId !== ownerId) continue;
        if (call.tool === 'sidekick_say') {
          const replyText = typeof call.args.text === 'string' ? call.args.text.trim() : '';
          if (replyText) {
            lastReply = replyText;
            ui.say(replyText);
            syncHud();
          }
          continue;
        }
        const cap = capByName.get(call.tool);
        if (!cap) continue;
        const checked = validateArgs(cap, call.args);
        if (!checked.ok) continue;
        cap.run(checked.args, {
          ...capCtx,
          dispatchTask: (behaviour) => dispatchTask(behaviour, commandId),
        });
      }
      return calls;
    } catch (err) {
      if (!signal.aborted) obs.error(err, { kind: 'sidekick.plan' });
      return [];
    } finally {
      if (activePlanAbort === controller) activePlanAbort = null;
    }
  }

  function stop(): void {
    if (disposed) return;
    disposed = true;
    activePlanAbort?.abort();
    activePlanAbort = null;
    for (const entry of pendingRefs.values()) {
      clearTimeout(entry.timer);
      entry.resolve([]);
    }
    pendingRefs.clear();
    for (const entry of pendingCaptures.values()) {
      clearTimeout(entry.timer);
      entry.resolve(null);
    }
    pendingCaptures.clear();
    for (const unsub of unsubs.splice(0)) unsub();
    unregisterWebMcp();
    try {
      app.render?.send({ v: 1, type: 'setSidekickState', state: null });
    } catch {
      // Ignore already-closed render channel.
    }
    postTrustedSession(null);
    ui.dispose();
    if (ownsBrain) brain.dispose();
  }

  return {
    active: true,
    ownerId,
    sidekick,
    submitCommand,
    recall: () => {
      recall();
    },
    undo,
    getState: () => liveState,
    getPanelElement: () => ui.panelElement,
    getOpenerButton: () => ui.openerButton,
    stop,
  };
}
