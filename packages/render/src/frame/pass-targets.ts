// Structural pass-target forwarding and worker early-queue helpers for `Renderer` and
// `startRenderWorker` without statically importing lazy pass modules (`craft`, `shader-debug`,
// `sidekick`; #4765, #5766).
import {
  CRAFT_FLAG,
  type CraftTelemetry,
  MAX_RENDER_SIDEKICKS,
  type MainToRender,
  type Quality,
  type QualityPreset,
  type RenderPass,
  type RenderToMain,
  type RingSpec,
  type ShaderDebugMode,
  type ShaderDebugProbe,
  type SidekickRenderState,
  type SidekickRenderUpdate,
  type WaterHouseSite,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';

interface RenderFlagsTarget {
  setRenderFlags(flags: ReadonlySet<string>): void;
}

interface CraftLookaheadTarget {
  setCraftLookaheadState(state: CraftTelemetry, enabled: boolean): void;
}

interface CraftPassTarget {
  setCraftState(state: CraftTelemetry): void;
}

interface SidekickPassTarget {
  setSidekickState(update: SidekickRenderUpdate): void;
}

interface ShaderDebugPassTarget {
  setMode(mode: ShaderDebugMode): void;
  setSplitX(splitX: number): void;
  requestProbe(normX: number, normY: number): Promise<ShaderDebugProbe | null>;
}

function isShaderDebugPass(p: RenderPass | undefined): p is RenderPass & ShaderDebugPassTarget {
  return Boolean(
    p &&
      typeof (p as Partial<ShaderDebugPassTarget>).setMode === 'function' &&
      typeof (p as Partial<ShaderDebugPassTarget>).setSplitX === 'function' &&
      typeof (p as Partial<ShaderDebugPassTarget>).requestProbe === 'function',
  );
}

function isSidekickPass(p: RenderPass | undefined): p is RenderPass & SidekickPassTarget {
  return Boolean(
    p &&
      p.name === 'sidekick' &&
      typeof (p as Partial<SidekickPassTarget>).setSidekickState === 'function',
  );
}

function isValidSidekickState(state: SidekickRenderState | null | undefined): boolean {
  if (!state || typeof state !== 'object' || !state.sidekick) return false;
  const { pos, look } = state.pose ?? {};
  return (
    !!pos &&
    !!look &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h) &&
    Number.isFinite(look.yaw)
  );
}

export function applyRenderFlagsToPasses(
  passes: readonly RenderPass[],
  flags: ReadonlySet<string>,
): void {
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i];
    if (p && typeof (p as Partial<RenderFlagsTarget>).setRenderFlags === 'function') {
      (p as RenderPass & RenderFlagsTarget).setRenderFlags(flags);
    }
  }
}

export function applyShaderDebugToPasses(
  passes: readonly RenderPass[],
  mode: ShaderDebugMode | null,
  splitX: number | undefined,
): void {
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i];
    if (isShaderDebugPass(p)) {
      if (mode !== null) p.setMode(mode);
      if (splitX !== undefined) p.setSplitX(splitX);
    }
  }
}

export function probeShaderDebugInPasses(
  passes: readonly RenderPass[],
  normX: number,
  normY: number,
): Promise<ShaderDebugProbe | null> {
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i];
    if (isShaderDebugPass(p)) return p.requestProbe(normX, normY);
  }
  return Promise.resolve(null);
}

export function applyCraftStateToPasses(
  passes: readonly RenderPass[],
  state: CraftTelemetry,
  flags: ReadonlySet<string>,
): void {
  const craftEnabled = flags.has(CRAFT_FLAG);
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i];
    if (
      p &&
      p.name === 'craft' &&
      typeof (p as Partial<CraftPassTarget>).setCraftState === 'function'
    ) {
      (p as RenderPass & CraftPassTarget).setCraftState(state);
    }
    if (p && typeof (p as Partial<CraftLookaheadTarget>).setCraftLookaheadState === 'function') {
      (p as RenderPass & CraftLookaheadTarget).setCraftLookaheadState(state, craftEnabled);
    }
  }
}

/**
 * Buffers bounded `?flags=sidekick` drone updates across async pass loading, ring switches, and
 * WebGPU device recovery without eagerly importing `src/sidekick/` (#5766).
 */
export class SidekickStateRouter {
  readonly #states = new Map<string, SidekickRenderState>();
  #lastRing: RingSpec | null = null;

  syncRing(ring: RingSpec): void {
    const prev = this.#lastRing;
    this.#lastRing = ring;
    if (
      prev &&
      prev !== ring &&
      (prev.seed !== ring.seed ||
        prev.circumferenceM !== ring.circumferenceM ||
        prev.ends !== ring.ends)
    ) {
      this.#states.clear();
    }
  }

  update(update: SidekickRenderUpdate, passes: readonly RenderPass[]): void {
    if (!update || typeof update !== 'object') return;
    let normalized: SidekickRenderUpdate;
    if (update.state === null) {
      if (typeof update.sidekick === 'string' && update.sidekick.length > 0) {
        this.#states.delete(update.sidekick);
        normalized = { state: null, sidekick: update.sidekick };
      } else {
        this.#states.clear();
        normalized = { state: null };
      }
    } else if (isValidSidekickState(update.state)) {
      const s = update.state;
      if (!this.#states.has(s.sidekick) && this.#states.size >= MAX_RENDER_SIDEKICKS) {
        const oldestKey = this.#states.keys().next().value;
        if (oldestKey !== undefined) this.#states.delete(oldestKey);
      }
      this.#states.set(s.sidekick, s);
      normalized = { state: s };
    } else {
      return;
    }
    for (let i = 0; i < passes.length; i++) {
      const p = passes[i];
      if (isSidekickPass(p)) p.setSidekickState(normalized);
    }
  }

  syncPasses(passes: readonly RenderPass[]): void {
    if (this.#states.size === 0) return;
    for (let i = 0; i < passes.length; i++) {
      const p = passes[i];
      if (isSidekickPass(p)) {
        for (const state of this.#states.values()) p.setSidekickState({ state });
      }
    }
  }

  clear(): void {
    this.#states.clear();
    this.#lastRing = null;
  }
}

// #6497: the only surveyed solo pad (sill-weir, small, terrain v2).
// Pin the generation/override key and rounded survey coordinates, not the ring name.
// #6658: default class atmosphere and the offline fixture have distinct saves.
function isWaterHouseKey(key: string): boolean {
  return (
    key === '1-dev:d1257431e23b586d:31e89f3b6ec5d7af' ||
    key === '1-dev:d1257431e23b586d:4905dbdbb0bf4874'
  );
}
type SiteUpdate = Extract<MainToRender, { type: 'setWaterHouseSite' }>;
interface SiteTarget {
  setWaterHouseSite(site: WaterHouseSite | null): void;
}

function validSiteUpdate({ ringKey: key, site }: SiteUpdate): boolean {
  if (!isWaterHouseKey(key)) return false;
  if (site === null) return true;
  const p = site?.pos;
  return (
    !!p &&
    site.faultId === 'ls-8' &&
    typeof site.completed === 'boolean' &&
    p.ts0 === 272725 &&
    Number.isFinite(p.s) &&
    Math.abs(p.s - 21.3333) < 0.01 &&
    Number.isFinite(p.u) &&
    Math.abs(p.u + 214435.11) < 0.01 &&
    Number.isFinite(p.h) &&
    Math.abs(p.h - 681.13) < 0.01
  );
}

/** Keep one snapshot through lazy mounting/device replacement, never across setRing. */
export function createWaterHouseBridge() {
  let owner: RingSpec | null = null;
  let current: WaterHouseSite | null = null;
  let target: SiteTarget | null = null;
  function publish(site: WaterHouseSite | null) {
    try {
      target?.setWaterHouseSite(site);
    } catch (error) {
      obs.error(error, { kind: 'render.waterHouseSite' });
    }
  }
  function clear() {
    owner = null;
    if (current) publish(null);
    current = null;
  }
  return {
    setRing(spec: RingSpec, flags: ReadonlySet<string>) {
      clear();
      if (
        flags.has('water-house') &&
        flags.has('hero-landmarks') &&
        flags.has('ring-repairs') &&
        !flags.has('shared-worlds') &&
        spec?.terrainVersion === 2 &&
        spec.ringClass === 'small' &&
        spec.condition === 'failing' &&
        isWaterHouseKey(ringKey(spec))
      )
        owner = spec;
    },
    mount(passes: readonly RenderPass[], ring: RingSpec, grounded: boolean) {
      if (owner && owner !== ring) return;
      const hero = passes.find((p) => p.name === 'hero-landmarks') as
        | (RenderPass & Partial<SiteTarget>)
        | undefined;
      if (!grounded && hero === target && current) publish(null);
      const next =
        grounded && typeof hero?.setWaterHouseSite === 'function' ? (hero as SiteTarget) : null;
      if (target === next) return;
      target = next;
      if (current) publish(current);
    },
    apply(message: SiteUpdate) {
      if (!owner || !validSiteUpdate(message) || ringKey(owner) !== message.ringKey) return;
      const { site } = message;
      if (site?.completed === current?.completed) return;
      current = site;
      publish(site);
    },
    reset() {
      clear();
      target = null;
    },
  };
}

function isCoalescableWorkerEarly(m: MainToRender): boolean {
  return (
    m.type === 'resize' ||
    m.type === 'setRing' ||
    m.type === 'setQuality' ||
    m.type === 'setShaderDebug' ||
    m.type === 'setArtificialRepairs' ||
    m.type === 'setWaterHouseSite' ||
    m.type === 'setCraftState' ||
    m.type === 'setPlantings' ||
    m.type === 'setHullView'
  );
}

export function enqueueRenderWorkerEarly(
  early: MainToRender[],
  msg: MainToRender,
  maxEarly: number,
  isCoalescable: (m: MainToRender) => boolean = isCoalescableWorkerEarly,
): void {
  // Reject malformed or foreign clears before they can evict a pending snapshot.
  if (msg.type === 'setWaterHouseSite' && !validSiteUpdate(msg)) return;
  if (isCoalescable(msg)) {
    for (let i = early.length - 1; i >= 0; i--) {
      const prev = early[i];
      if (!prev) continue;
      if (
        prev.type === 'setWaterHouseSite' &&
        msg.type === 'setWaterHouseSite' &&
        prev.ringKey !== msg.ringKey
      )
        continue;
      if (
        prev.type === msg.type ||
        (msg.type === 'setRing' &&
          (prev.type === 'setArtificialRepairs' ||
            prev.type === 'setWaterHouseSite' ||
            prev.type === 'setSidekickState'))
      ) {
        early.splice(i, 1);
      }
    }
  } else if (msg.type === 'setSidekickState') {
    const clearAll = msg.state === null && msg.sidekick === undefined;
    const targetId = msg.state ? msg.state.sidekick : msg.sidekick;
    for (let i = early.length - 1; i >= 0; i--) {
      const prev = early[i];
      if (prev?.type !== 'setSidekickState') continue;
      if (clearAll) {
        early.splice(i, 1);
      } else {
        const prevId = prev.state ? prev.state.sidekick : prev.sidekick;
        if (targetId !== undefined && prevId === targetId) early.splice(i, 1);
      }
    }
    if (early.length >= maxEarly) early.shift();
  } else if (early.length >= maxEarly) {
    early.shift();
  }
  early.push(msg);
}

export function dispatchWorkerSidekickState(
  sink: { setSidekickState(update: SidekickRenderUpdate): void },
  msg: Extract<MainToRender, { type: 'setSidekickState' }>,
): void {
  if (msg.state === null) {
    sink.setSidekickState(
      msg.sidekick !== undefined ? { state: null, sidekick: msg.sidekick } : { state: null },
    );
  } else if (msg.state) {
    sink.setSidekickState({ state: msg.state });
  }
}

export type WorkerSidekickCaptureRenderer = Pick<
  import('./renderer.ts').Renderer,
  'captureOneShot'
>;

export interface WorkerSidekickCaptureOptions {
  readonly getRenderer: () => WorkerSidekickCaptureRenderer | null;
  readonly getFlags: () => ReadonlySet<string>;
  readonly getQuality: () => Quality;
  readonly getPreset: () => QualityPreset | undefined;
  readonly isStopped: () => boolean;
  readonly post: (
    msg: Extract<RenderToMain, { type: 'sidekickCapture' }>,
    transfer: [ArrayBuffer],
  ) => void;
  readonly onError: (err: unknown) => void;
}

type SidekickCaptureMod = typeof import('../sidekick-capture/index.ts');
type SidekickCaptureHandler = ReturnType<SidekickCaptureMod['createSidekickCaptureHandler']>;

let sidekickCaptureModPromise: Promise<SidekickCaptureMod> | null = null;

function loadSidekickCaptureModule(): Promise<SidekickCaptureMod> {
  sidekickCaptureModPromise ??= import('../sidekick-capture/index.ts');
  return sidekickCaptureModPromise;
}

/**
 * Lazily loads `src/sidekick-capture/` on first `captureForSidekick` request so bare `/` stays
 * free of eager sidekick-capture imports, enforcing single-flight capture & clean teardown.
 */
export function createWorkerSidekickCaptureDispatch(opts: WorkerSidekickCaptureOptions): {
  handle(msg: Extract<MainToRender, { type: 'captureForSidekick' }>): void;
  reset(): void;
} {
  let activeHandler: SidekickCaptureHandler | null = null;
  let handlerRenderer: WorkerSidekickCaptureRenderer | null = null;
  let inFlight = false;

  const getOrCreateHandler = (
    mod: SidekickCaptureMod,
    r: WorkerSidekickCaptureRenderer,
  ): SidekickCaptureHandler => {
    if (!activeHandler || handlerRenderer !== r) {
      handlerRenderer = r;
      activeHandler = mod.createSidekickCaptureHandler({
        get flags() {
          return opts.getFlags();
        },
        get quality() {
          return opts.getQuality();
        },
        get preset() {
          return opts.getPreset();
        },
        ...mod.createGuardedCapture(r),
      });
    }
    return activeHandler;
  };

  return {
    handle(msg) {
      const r = opts.getRenderer();
      if (!r || opts.isStopped()) return;
      if (inFlight || activeHandler?.busy) {
        opts.onError(new Error('sidekick capture already in progress'));
        return;
      }
      if (!opts.getFlags().has('sidekick')) {
        opts.onError(new Error('sidekick capture rejected: sidekick flag is disabled'));
        return;
      }
      inFlight = true;
      void (async () => {
        try {
          const mod = await loadSidekickCaptureModule();
          if (opts.isStopped() || opts.getRenderer() !== r) return;
          const result = await getOrCreateHandler(mod, r).handle(msg);
          if (opts.isStopped() || opts.getRenderer() !== r) return;
          opts.post(result.reply, result.transfer);
        } catch (err) {
          if (!opts.isStopped()) opts.onError(err);
        } finally {
          inFlight = false;
        }
      })();
    },
    reset() {
      activeHandler = null;
      handlerRenderer = null;
      inFlight = false;
    },
  };
}

/**
 * Publishes low-frequency zero-alloc scene workload gauges (`render.terrain.drawn`,
 * `render.draws`, `render.triangles`) from mounted passes that expose read-only stats.
 */
export function publishSceneWorkloadGauges(passes: readonly RenderPass[]): void {
  let drawnTiles = -1;
  let drawCalls = 0;
  let hasDrawCalls = false;
  let triangles = 0;
  let hasTriangles = false;
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i] as RenderPass & {
      readonly stats?: {
        readonly drawnTiles?: number;
        readonly drawCalls?: number;
        readonly triangles?: number;
      };
      getStats?: () => {
        readonly drawnTiles?: number;
        readonly drawCalls?: number;
        readonly triangles?: number;
      };
    };
    if (!p) continue;
    let s:
      | { readonly drawnTiles?: number; readonly drawCalls?: number; readonly triangles?: number }
      | undefined;
    try {
      s = typeof p.getStats === 'function' ? p.getStats() : p.stats;
    } catch {
      continue;
    }
    if (!s || typeof s !== 'object') continue;
    if (p.name === 'terrain' && typeof s.drawnTiles === 'number' && Number.isFinite(s.drawnTiles)) {
      drawnTiles = Math.max(0, Math.round(s.drawnTiles));
    }
    if (typeof s.drawCalls === 'number' && Number.isFinite(s.drawCalls) && s.drawCalls >= 0) {
      drawCalls += Math.round(s.drawCalls);
      hasDrawCalls = true;
    }
    if (typeof s.triangles === 'number' && Number.isFinite(s.triangles) && s.triangles >= 0) {
      triangles += Math.round(s.triangles);
      hasTriangles = true;
    }
  }
  if (drawnTiles >= 0) obs.gauge('render.terrain.drawn', drawnTiles);
  if (hasDrawCalls) obs.gauge('render.draws', drawCalls);
  if (hasTriangles) obs.gauge('render.triangles', triangles);
}
