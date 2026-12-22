// Lazy worker bridge for `?flags=sidekick` (#5761, #5762).
// Dynamically imported by `worker.ts` ONLY when `world.flags.has('sidekick')`, keeping bare `/`
// and non-sidekick worlds completely free of sidekick and ref-resolver code.
import type { MainToSim, RingPos, SidekickRef, SimToMain } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { World } from './core/types.ts';
import {
  normalizeTrustedSidekickSession,
  type SidekickPlaceSimMessage,
  type SidekickSelectSimMessage,
  type TrustedSidekickSession,
} from './core/worker-sideband.ts';
import { isFullRingSpec } from './player/system.ts';
import { bindSidekick, handleSidekick } from './sidekick/entity.ts';
import {
  drainSidekickBuildStates,
  getSidekickBuildInstances,
  getSidekickBuildJobState,
  undoWorldSidekickBuildJob,
} from './sidekick-build/session.ts';
import { createRefResolver, type RefResolverOptions } from './sidekick-refs/resolver.ts';

type SidekickCommand = Parameters<typeof handleSidekick>[1];
type ResolveRefsMessage = Extract<MainToSim, { type: 'resolveRefs' }>;
type RefsResolvedReply = Extract<SimToMain, { type: 'refsResolved' }>;

export interface SidekickWorkerBridgeOptions {
  readonly resolverOptions?: RefResolverOptions;
}

interface SidekickPlacesReply {
  readonly __arcwardSidekickPlaces: true;
  readonly id?: number;
  readonly ringKey: string;
  readonly places: ReadonlyArray<{ readonly name: string; readonly pos: RingPos }>;
}

interface SidekickWorkerBridge {
  setSession(
    world: World,
    session: { readonly ownerId: string | null; readonly sidekick?: string } | null,
  ): void;
  onRingChanged(world: World): void;
  handleCommand(world: World, message: SidekickCommand, flushOutbox: (w: World) => void): boolean;
  handleResolveRefs(world: World, message: ResolveRefsMessage): RefsResolvedReply | null;
  handlePlace(world: World, message: SidekickPlaceSimMessage): SidekickPlacesReply | null;
  handleSelect(world: World, message: SidekickSelectSimMessage): void;
  /** Select the tracked build that contains this building part (null clears). */
  selectBuild(world: World, partId: number | null): boolean;
  dispose(world: World): void;
}

function undoBuild(world: World, ownerId: string, sidekick: string, jobId: string) {
  if (!getSidekickBuildJobState(world, jobId)) return undefined;
  const result = undoWorldSidekickBuildJob(world, { ownerId, sidekick, jobId });
  world.outbox.push(...drainSidekickBuildStates(world));
  return result.ok;
}

/** Creates one isolated sidekick + ref-resolver controller bound to a single sim worker run. */
export function createSidekickWorkerBridge(
  options: SidekickWorkerBridgeOptions = {},
): SidekickWorkerBridge {
  let spawnAnchor: RingPos | null = null;
  let trusted: TrustedSidekickSession | null = null;
  let resolver: ReturnType<typeof createRefResolver> | null = null;

  function rebind(world: World): void {
    if (!world.flags.has('sidekick') || !world.ring || !trusted || !resolver) {
      bindSidekick(world, null);
      return;
    }
    const bound = trusted;
    const activeResolver = resolver;
    bindSidekick(
      world,
      bound.ownerId,
      (ref: SidekickRef): RingPos | null => {
        const reply = activeResolver.handle(world, {
          v: 1,
          type: 'resolveRefs',
          ownerId: bound.ownerId,
          sidekick: bound.sidekick,
          id: 0,
          refs: [ref],
        });
        return reply?.refs[0]?.pos ?? null;
      },
      spawnAnchor,
    );
  }

  return {
    setSession(world, rawSession) {
      const next = normalizeTrustedSidekickSession(rawSession);
      if (!next) {
        resolver?.selection.select(world, null);
        trusted = null;
        resolver = null;
        bindSidekick(world, null);
        return;
      }
      if (!trusted || trusted.ownerId !== next.ownerId || trusted.sidekick !== next.sidekick) {
        resolver?.selection.select(world, null);
        trusted = next;
        resolver = createRefResolver(next, undefined, options.resolverOptions);
      }
      rebind(world);
    },

    onRingChanged(world) {
      // Keep spawn protection fixed even if the session binds after the player moves.
      spawnAnchor = { ...world.view.pos };
      resolver?.selection.select(world, null);
      rebind(world);
    },

    handleCommand(world, message, flushOutbox) {
      if (!world.flags.has('sidekick') || !trusted) return false;
      const address = message.type === 'sidekickTask' ? message.task : message;
      if (address?.ownerId !== trusted.ownerId || address?.sidekick !== trusted.sidekick) {
        return false;
      }
      const accepted = handleSidekick(world, message, undoBuild);
      if (world.outbox.length > 0) flushOutbox(world);
      return accepted;
    },

    handleResolveRefs(world, message) {
      if (!world.flags.has('sidekick') || !trusted || !resolver) return null;
      return resolver.handle(world, message);
    },

    handlePlace(world, message) {
      if (!world.flags.has('sidekick') || !trusted || !resolver || !world.ring) return null;
      if (!isFullRingSpec(world.ring)) return null;
      const rk = ringKey(world.ring);
      if (message.op === 'name') {
        resolver.places.name(rk, message.name, message.pos);
        return null;
      }
      if (message.op === 'forget') {
        resolver.places.forget(rk, message.name);
        return null;
      }
      const places = resolver.places.list(rk);
      return message.id !== undefined
        ? { __arcwardSidekickPlaces: true, id: message.id, ringKey: rk, places }
        : { __arcwardSidekickPlaces: true, ringKey: rk, places };
    },

    handleSelect(world, message) {
      if (!world.flags.has('sidekick') || !world.flags.has('sidekick-build')) return;
      if (!trusted || !resolver || !world.ring || !isFullRingSpec(world.ring)) return;
      if (message.ownerId !== trusted.ownerId || message.sidekick !== trusted.sidekick) return;
      if (message.ringKey !== ringKey(world.ring)) return;
      if (message.op === 'clear') resolver.selection.select(world, null);
      else if (message.op === 'select') resolver.selectReticle(world);
    },

    selectBuild(world, partId) {
      if (!world.flags.has('sidekick') || !world.flags.has('sidekick-build')) return false;
      if (!trusted || !resolver || !world.ring) return false;
      // The owner selects a building part in the world; select the tracked build instance
      // that contains it (the id `build.modify` takes), or nothing.
      let instanceId: number | null = null;
      if (partId !== null) {
        for (const [id, parts] of getSidekickBuildInstances(world)) {
          if (parts.some((part) => part.id === partId)) {
            instanceId = id;
            break;
          }
        }
      }
      resolver.selection.select(world, instanceId);
      return true;
    },

    dispose(world) {
      resolver?.selection.select(world, null);
      trusted = null;
      resolver = null;
      bindSidekick(world, null);
    },
  };
}
