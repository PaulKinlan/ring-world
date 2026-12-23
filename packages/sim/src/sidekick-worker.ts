// Lazy worker bridge for `?flags=sidekick` (#5761, #5762).
// Dynamically imported by `worker.ts` ONLY when `world.flags.has('sidekick')`, keeping bare `/`
// and non-sidekick worlds completely free of sidekick and ref-resolver code.
import {
  isBuildStep,
  type MainToSim,
  type RingPos,
  type SidekickRef,
  type SimToMain,
} from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { getBuildingLog } from './building/system.ts';
import type { World } from './core/types.ts';
import {
  normalizeTrustedSidekickSession,
  type SidekickPlaceSimMessage,
  type SidekickSelectSimMessage,
  type TrustedSidekickSession,
} from './core/worker-sideband.ts';
import { isFullRingSpec } from './player/system.ts';
import { bindSidekick, handleSidekick, hasSidekickDrone } from './sidekick/entity.ts';
import {
  bindSidekickBuild,
  drainSidekickBuildStates,
  getSidekickBuildInstances,
  getSidekickBuildJobState,
  handleSidekickBuildMessage,
  recallSidekickBuild,
  stepWorldSidekickBuild,
  undoWorldSidekickBuildJob,
} from './sidekick-build/session.ts';
import { createRefResolver, type RefResolverOptions } from './sidekick-refs/resolver.ts';

type SidekickCommand =
  | Parameters<typeof handleSidekick>[1]
  | Parameters<typeof handleSidekickBuildMessage>[1];
type ResolveRefsMessage = Extract<MainToSim, { type: 'resolveRefs' }>;
type RefsResolvedReply = Extract<SimToMain, { type: 'refsResolved' }>;

export interface SidekickWorkerBridgeOptions {
  readonly resolverOptions?: RefResolverOptions;
  readonly postParts?: (message: unknown) => void;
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

/** Creates one isolated sidekick + ref-resolver controller bound to a single sim worker run. */
export function createSidekickWorkerBridge(
  options: SidekickWorkerBridgeOptions = {},
): SidekickWorkerBridge {
  let spawnAnchor: RingPos | null = null;
  let trusted: TrustedSidekickSession | null = null;
  let resolver: ReturnType<typeof createRefResolver> | null = null;

  let publishParts: ((clear?: boolean) => void) | undefined;

  function undoBuild(world: World, ownerId: string, sidekick: string, jobId: string) {
    if (!getSidekickBuildJobState(world, jobId)) return undefined;
    const result = undoWorldSidekickBuildJob(world, { ownerId, sidekick, jobId });
    // Rollback can restore removed parts without emitting a placement receipt.
    if (result.ok) publishParts?.();
    world.outbox.push(...drainSidekickBuildStates(world));
    return result.ok;
  }

  function rebind(world: World): void {
    publishParts?.(true);
    publishParts = undefined;
    if (!world.flags.has('sidekick') || !world.ring || !trusted || !resolver) {
      bindSidekick(world, null);
      bindSidekickBuild(world, null);
      return;
    }
    const bound = trusted;
    const activeResolver = resolver;
    const resolve = (ref: SidekickRef): RingPos | null => {
      const reply = activeResolver.handle(world, {
        v: 1,
        type: 'resolveRefs',
        ownerId: bound.ownerId,
        sidekick: bound.sidekick,
        id: 0,
        refs: [ref],
      });
      return reply?.refs[0]?.pos ?? null;
    };
    const building = bindSidekickBuild(world, {
      ...bound,
      resolve,
      spawnAnchor,
      resolveSelected: () => activeResolver.resolveSelected(world),
      ...(world.flags.has('shared-worlds') || world.flags.has('shared-edits')
        ? {
            canBuild: (cell, owner) => world.canBuildOnLand?.(cell, owner) === true,
          }
        : {}),
    });
    if (building && options.postParts && isFullRingSpec(world.ring)) {
      const log = getBuildingLog(world);
      // IDs increase across rollback. Exclude older sessions even for the same owner.
      const firstId = log.nextId;
      const prefix = `agent:sidekick:${bound.ownerId}:`;
      const key = ringKey(world.ring);
      let visible = false;
      publishParts = (clear) => {
        const parts = clear
          ? []
          : log.parts.filter(
              (p) => p.id >= firstId && p.authorKind === 'agent' && p.author?.startsWith(prefix),
            );
        if (!visible && parts.length === 0) return;
        visible = parts.length > 0;
        options.postParts?.({
          v: 1,
          type: '__arcwardSidekickParts',
          ...bound,
          ringKey: key,
          parts,
        });
      };
    }
    // Keep the build runtime in this lazy worker module, not the shared entity chunk.
    bindSidekick(
      world,
      bound.ownerId,
      resolve,
      spawnAnchor,
      building
        ? (motion, dt) => {
            const pose = { pos: motion.pos, grounded: motion.mode === 'walk' };
            const result = stepWorldSidekickBuild(world, dt, pose);
            if (result.phase === 'idle') return 'idle';
            if (result.statesEmitted.some((state) => state.receipt)) publishParts?.();
            motion.applyBuildPose(pose.pos, pose.grounded);
            world.outbox.push(...drainSidekickBuildStates(world));
            return result.activeJobId ? 'running' : 'finished';
          }
        : null,
    );
  }

  return {
    setSession(world, rawSession) {
      const next = normalizeTrustedSidekickSession(rawSession);
      if (!next) {
        resolver?.selection.select(world, null);
        trusted = null;
        resolver = null;
        rebind(world);
        return;
      }
      if (trusted?.ownerId === next.ownerId && trusted.sidekick === next.sidekick) return;
      resolver?.selection.select(world, null);
      trusted = next;
      resolver = createRefResolver(next, undefined, options.resolverOptions);
      rebind(world);
    },

    onRingChanged(world) {
      // Keep spawn protection fixed even if the session binds after the player moves.
      spawnAnchor = { ...world.view.pos };
      resolver?.selection.select(world, null);
      rebind(world);
    },

    handleCommand(world, message, flushOutbox) {
      if (!world.flags.has('sidekick') || !trusted || message.v !== 1) return false;
      const address =
        message.type === 'sidekickTask'
          ? message.task
          : message.type === 'sidekickBuildJob'
            ? message.job
            : message;
      if (address?.ownerId !== trusted.ownerId || address?.sidekick !== trusted.sidekick) {
        return false;
      }
      let accepted: boolean;
      if (message.type === 'sidekickBuildJob' || message.type === 'sidekickJobStop') {
        if (!hasSidekickDrone(world, trusted.sidekick)) return false;
        if (message.type === 'sidekickBuildJob' && !isBuildStep(message.step)) return false;
        accepted = handleSidekickBuildMessage(world, message);
        world.outbox.push(...drainSidekickBuildStates(world));
      } else {
        accepted = handleSidekick(world, message, undoBuild);
        if (accepted && message.type === 'sidekickRecall') recallSidekickBuild(world);
      }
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
      rebind(world);
    },
  };
}
