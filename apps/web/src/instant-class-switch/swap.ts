// Live worker-pool ring class hot-swapper (#179): dynamically imports terrain ground evaluation
// only on the first class switch so initial boot bundle size stays unchanged.
import type { RingClass, RingSpec } from '@arcward/core';
import type { App } from '../app.ts';
import {
  buildRing,
  type RingSpecOptions,
  resolvePreservedTerrainVersion,
  usesClassAtmosphere,
} from '../world.ts';
import { buildHotSwapAddress, computeHotSwapTransform, projectRingSpawn } from './transform.ts';

export interface GroundSampler {
  heightAt(ts0: number, s: number, u: number): number;
}

export interface SwapController {
  swap(ringClass: RingClass, opts: { preserveView: boolean }): Promise<void>;
  stop(): void;
}

export interface CreateSwapControllerOptions {
  /** Optional injection for deterministic unit tests; defaults to lazy `@arcward/worldgen` import. */
  getGround?: (spec: RingSpec) => Promise<GroundSampler>;
}

const groundCache = new WeakMap<RingSpec, GroundSampler>();
const FLAT_GROUND: GroundSampler = { heightAt: () => 0 };
let worldgenModulePromise: Promise<typeof import('./worldgen-ground-shim.ts')> | undefined;

async function defaultGetGround(spec: RingSpec): Promise<GroundSampler> {
  if (!spec || typeof spec.seed !== 'bigint' || typeof spec.ringClass !== 'string') {
    return FLAT_GROUND;
  }
  let cached = groundCache.get(spec);
  if (!cached) {
    if (!worldgenModulePromise) {
      const pending = import('./worldgen-ground-shim.ts').catch((err) => {
        if (worldgenModulePromise === pending) worldgenModulePromise = undefined;
        throw err;
      });
      worldgenModulePromise = pending;
    }
    try {
      const { groundFor, sharedMainRingContext } = await worldgenModulePromise;
      cached = groundFor(sharedMainRingContext(spec));
      groundCache.set(spec, cached);
    } catch {
      return FLAT_GROUND;
    }
  }
  return cached;
}

function sampleGroundSeaLevel(
  sampler: GroundSampler | null | undefined,
  ts0: number,
  s: number,
  u: number,
): number {
  if (!sampler || typeof sampler.heightAt !== 'function') return 0;
  try {
    const h = sampler.heightAt(
      Number.isFinite(ts0) ? ts0 : 0,
      Number.isFinite(s) ? s : 0,
      Number.isFinite(u) ? u : 0,
    );
    // Clamp submerged seabed samples to sea level (0 m) so fly clearance stays above water.
    return Number.isFinite(h) ? Math.max(0, h) : 0;
  } catch {
    return 0;
  }
}

/** Creates a serialized hot-swap controller bound to `app`. */
export function createSwapController(
  app: App,
  opts: CreateSwapControllerOptions = {},
): SwapController {
  const safeOpts: CreateSwapControllerOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const getGround =
    typeof safeOpts.getGround === 'function' ? safeOpts.getGround : defaultGetGround;
  let stopped = false;
  let queue: Promise<void> = Promise.resolve();

  const resolveGround = async (spec: RingSpec): Promise<GroundSampler> => {
    try {
      return (await getGround(spec)) ?? FLAT_GROUND;
    } catch {
      return FLAT_GROUND;
    }
  };

  const runSwap = async (ringClass: RingClass, preserveView: boolean): Promise<void> => {
    if (
      stopped ||
      !app ||
      typeof app !== 'object' ||
      typeof ringClass !== 'string' ||
      ringClass.length === 0
    ) {
      return;
    }
    const oldSpec = app.spec;
    let currentView: ReturnType<NonNullable<App['readCurrentView']>> = null;
    try {
      currentView = app.readCurrentView?.() ?? null;
    } catch {
      currentView = null;
    }
    const currentAddress = app.address;
    if (!oldSpec || !currentView || !currentAddress || !app.updateRing) return;
    if (oldSpec.ringClass === ringClass) return;

    const classAtmosphere = usesClassAtmosphere(currentAddress, app.flags);
    const terrainVersion = resolvePreservedTerrainVersion(oldSpec);
    const ringOptions: RingSpecOptions = {
      ...(classAtmosphere ? { classAtmosphere: true } : {}),
      ...(terrainVersion === 2 ? { terrainVersion: 2 } : {}),
    };
    const { spec: newSpec, corrected } = buildRing(
      currentAddress.ring,
      { ...(currentAddress.overrides ?? {}), ringClass },
      classAtmosphere || terrainVersion === 2 ? ringOptions : undefined,
    );

    const pos = currentView.pos;
    const targetSpawn = projectRingSpawn(oldSpec, newSpec, pos);

    let oldGroundH = 0;
    let newGroundH = 0;
    if (currentView.mode === 'fly' && preserveView) {
      const [oldGround, newGround] = await Promise.all([
        resolveGround(oldSpec),
        resolveGround(newSpec),
      ]);
      if (stopped) return;
      oldGroundH = sampleGroundSeaLevel(oldGround, pos?.ts0, pos?.s, pos?.u);
      newGroundH = sampleGroundSeaLevel(newGround, targetSpawn.ts0, targetSpawn.s, targetSpawn.u);
    }

    // Re-read the active spec in case boot/other updates ran; only proceed if unchanged from oldSpec.
    if (stopped || app.spec !== oldSpec) return;

    const transformed = computeHotSwapTransform({
      flags: app.flags,
      oldSpec,
      newSpec,
      pos,
      look: currentView.look,
      lastTimeS: currentView.timeS,
      mode: currentView.mode,
      oldGroundH,
      newGroundH,
    });

    const nextAddress = buildHotSwapAddress({
      flags: app.flags,
      spec: newSpec,
      correctedOverrides: corrected,
      currentAddress,
      spawn: transformed.spawn,
      look: transformed.look,
      timeS: transformed.timeS,
    });

    app.updateRing({
      spec: newSpec,
      address: nextAddress,
      spawn: transformed.spawn,
      look: transformed.look,
      timeS: transformed.timeS,
      ...(transformed.altM !== undefined ? { altM: transformed.altM } : {}),
      mode: currentView.mode,
      fromClass: oldSpec.ringClass,
      toClass: newSpec.ringClass,
      keepView: preserveView,
    });
  };

  return {
    swap(ringClass, swapOpts) {
      const safeSwapOpts: { preserveView?: boolean } =
        swapOpts && typeof swapOpts === 'object' && !Array.isArray(swapOpts) ? swapOpts : {};
      const preserveView = Boolean(safeSwapOpts.preserveView);
      const next = queue.then(() => runSwap(ringClass, preserveView));
      // Keep future swaps runnable even if one swap rejects unexpectedly.
      queue = next.catch(() => {});
      return next;
    },
    stop() {
      stopped = true;
    },
  };
}
