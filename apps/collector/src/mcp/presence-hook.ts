// Optional best-effort Headless MCP -> `RegionShardDO` 3D presence hook.
// Fires non-blocking `POST /internal/agent-pose` (matching `#2557` `agent-bridge.ts`) ONLY when
// an external MCP agent explicitly targets a shared `/w/<ring>` world AND either `opts.onAgentPose`
// or `env.REGION_SHARD_DO` is bound. Strictly zero-network & zero-error on private `/r/` worlds.
import type { RingPos } from '@arcward/core';
import type { Env } from '../env.ts';
import { regionShardDoId } from '../presence-do/types.ts';
import { regionCoordForPos } from './world-session.ts';

export type McpPresenceForm = 'explorer' | 'flycycle' | 'ship';
export type McpPresenceMode = 'walk' | 'glide' | 'flycycle' | 'ship' | 'swim' | 'fly';

export interface McpAgentPresencePayload {
  readonly authorId: string;
  readonly form: McpPresenceForm;
  readonly mode: McpPresenceMode;
  readonly pos: Readonly<RingPos>;
  readonly yawRad: number;
  readonly pitchRad: number;
  readonly velS: number;
  readonly velU: number;
  readonly velH: number;
  readonly circumferenceM: number;
}

export interface McpAgentPresenceEvent {
  readonly ringKey: string;
  readonly shardId: string;
  readonly rs: number;
  readonly ru: number;
  readonly payload: McpAgentPresencePayload;
}

/** Structural Cloudflare DurableObjectNamespace interface (avoids editing `env.ts`/`wrangler.jsonc`). */
export interface RegionShardNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}

export type EnvWithOptionalShardDo = Env & {
  readonly REGION_SHARD_DO?: RegionShardNamespaceLike;
};

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

/**
 * Classifies whether an MCP tool request explicitly targets a shared `/w/<ring>` world,
 * a private `/r/<ring>` world, or left world mode unspecified.
 */
export function classifyWorldAccess(
  args: Record<string, unknown>,
): 'shared' | 'private' | 'unspecified' {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    return 'unspecified';
  }
  const rawRingVal = own(args, 'ringKey');
  const rawRing = typeof rawRingVal === 'string' ? rawRingVal.trim().toLowerCase() : '';
  if (rawRing.startsWith('/r/') || rawRing.startsWith('r/')) return 'private';
  if (own(args, 'shared') === false) return 'private';
  const worldMode = own(args, 'worldMode');
  if (typeof worldMode === 'string') {
    const m = worldMode.trim().toLowerCase();
    if (m === 'private' || m === 'r') return 'private';
    if (m === 'shared' || m === 'w') return 'shared';
  }
  const worldPath = own(args, 'worldPath');
  if (typeof worldPath === 'string') {
    const p = worldPath.trim().toLowerCase();
    if (p.startsWith('/r/') || p.startsWith('r/')) return 'private';
    if (p.startsWith('/w/') || p.startsWith('w/')) return 'shared';
    if (p.length > 0) return 'private';
  }
  return 'unspecified';
}

export function presenceFormForNavMode(mode: McpPresenceMode): McpPresenceForm {
  if (mode === 'flycycle') return 'flycycle';
  if (mode === 'ship') return 'ship';
  return 'explorer';
}

/**
 * Best-effort non-blocking presence publisher to `opts.onAgentPose` and/or `env.REGION_SHARD_DO`.
 * Never throws and performs zero network I/O when on private `/r/` worlds or when unbound.
 */
export async function emitAgentPresencePose(
  params: {
    readonly ringKey: string;
    readonly authorId: string;
    readonly mode: McpPresenceMode;
    readonly pos: Readonly<RingPos>;
    readonly yawRad: number;
    readonly pitchRad: number;
    readonly velS?: number;
    readonly velU?: number;
    readonly velH?: number;
    readonly circumferenceM: number;
  },
  env: Env,
  onAgentPose?: (event: McpAgentPresenceEvent) => void | Promise<void>,
): Promise<{ readonly emitted: boolean; readonly shardId: string }> {
  if (
    !Number.isFinite(params.circumferenceM) ||
    params.circumferenceM <= 0 ||
    !params.pos ||
    !Number.isFinite(params.pos.ts0) ||
    !Number.isFinite(params.pos.s) ||
    !Number.isFinite(params.pos.u) ||
    !Number.isFinite(params.pos.h)
  ) {
    return { emitted: false, shardId: '' };
  }
  const { rs, ru } = regionCoordForPos(params.pos, params.circumferenceM);
  const shardId = regionShardDoId(params.ringKey, rs, ru, params.circumferenceM);
  const ns = (env as EnvWithOptionalShardDo).REGION_SHARD_DO;
  if (!onAgentPose && !ns) {
    return { emitted: false, shardId };
  }

  const payload: McpAgentPresencePayload = {
    authorId: params.authorId,
    form: presenceFormForNavMode(params.mode),
    mode: params.mode,
    pos: {
      ts0: params.pos.ts0,
      s: params.pos.s,
      u: params.pos.u,
      h: params.pos.h,
    },
    yawRad: Number.isFinite(params.yawRad) ? params.yawRad : 0,
    pitchRad: Number.isFinite(params.pitchRad) ? params.pitchRad : 0,
    velS: typeof params.velS === 'number' && Number.isFinite(params.velS) ? params.velS : 0,
    velU: typeof params.velU === 'number' && Number.isFinite(params.velU) ? params.velU : 0,
    velH: typeof params.velH === 'number' && Number.isFinite(params.velH) ? params.velH : 0,
    circumferenceM: params.circumferenceM,
  };
  const event: McpAgentPresenceEvent = {
    ringKey: params.ringKey,
    shardId,
    rs,
    ru,
    payload,
  };

  let emitted = false;
  if (onAgentPose) {
    try {
      await onAgentPose(event);
      emitted = true;
    } catch {
      // Best-effort presence callback must never fail an MCP tool call.
    }
  }
  if (ns && typeof ns.idFromName === 'function' && typeof ns.get === 'function') {
    try {
      const stub = ns.get(ns.idFromName(shardId));
      const res = await stub.fetch(
        new Request('https://region-shard.internal/internal/agent-pose', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
      );
      await res.body?.cancel().catch(() => {});
      emitted = true;
    } catch {
      // Best-effort DO bridge must never fail an MCP tool call.
    }
  }
  return { emitted, shardId };
}
