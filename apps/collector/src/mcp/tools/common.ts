// Shared types, rate limiters, argument validators, and session wrappers for MCP tools.
import type { RingEnds, RingPos, WorldGeneratorId } from '@arcward/core';
import type { AgentAutopilotConfig } from '@arcward/sim';
import type { Env } from '../../env.ts';
import { RateLimiter } from '../../lib/rate-limit.ts';
import { HourlyEditRateLimiter } from '../../shared-edits/store.ts';
import {
  type ProtectedZoneAnchor,
  SHARED_EDIT_PROTECTED_ZONE_M,
} from '../../shared-edits/validate.ts';
import type { McpAgentPresenceEvent } from '../presence-hook.ts';
import { perMinute } from '../tool-catalog.ts';
import { type McpAgentIdentity, type McpToolCallResult, parseOptionalRingPos } from '../types.ts';
import {
  createHeadlessMcpSession,
  type HeadlessMcpSession,
  parseMcpRingKey,
  type RingHabitatOverrides,
} from '../world-session.ts';

export const AGENT_CAIRN_REGION_CAP = 4;
export const AGENT_ECHO_REGION_CAP = 4;
export const VALID_SCOUT_GOALS = new Set<string>([
  'overlook',
  'waterfall',
  'ruin',
  'transit',
  'rim_cascade',
  'nearest_explorer',
]);
export const VALID_NAV_MODES = new Set<string>(['walk', 'glide', 'flycycle', 'ship']);

export interface McpToolExecutionError {
  readonly kind: 'invalid_params' | 'forbidden' | 'rate_limited' | 'conflict' | 'internal';
  readonly message: string;
}

export type McpToolExecutionOutcome =
  | { readonly ok: true; readonly result: McpToolCallResult }
  | { readonly ok: false; readonly error: McpToolExecutionError };

export const unsupportedRing: McpToolExecutionOutcome = {
  ok: false,
  error: { kind: 'invalid_params', message: 'invalid ringKey or unsupported world specification' },
};

export interface McpExecutionOptions {
  readonly readLimiter?: RateLimiter;
  readonly readIpLimiter?: RateLimiter;
  readonly writeLimiter?: RateLimiter;
  /** Per-IP bucket for write tools, checked in `handler.ts` before the tool runs. */
  readonly writeIpLimiter?: RateLimiter;
  readonly sharedEditLimiter?: HourlyEditRateLimiter;
  readonly protectedZones?: readonly ProtectedZoneAnchor[];
  readonly clientIpKey?: string;
  readonly skipHandlerIpLimit?: boolean;
  readonly verifiedAgent?: boolean;
  readonly onAgentPose?: (event: McpAgentPresenceEvent) => void | Promise<void>;
  readonly now?: () => number;
}

export const defaultReadLimiter = new RateLimiter(6, perMinute.read / 60);
export const defaultReadIpLimiter = new RateLimiter(60, 10);
export const defaultWriteLimiter = new RateLimiter(4, perMinute['world-edit'] / 60);
export const defaultWriteIpLimiter = new RateLimiter(8, 0.05);
export const defaultSharedEditLimiter = new HourlyEditRateLimiter();
export const DEFAULT_SPAWN_PROTECTED_ZONES: readonly ProtectedZoneAnchor[] = Object.freeze([
  Object.freeze({
    id: 'spawn-origin',
    kind: 'spawn',
    pos: Object.freeze({ ts0: 0, s: 0, u: 0, h: 0 }),
    radiusM: SHARED_EDIT_PROTECTED_ZONE_M,
  }),
]);

export interface ToolContext {
  readonly identity: McpAgentIdentity;
  readonly env: Env;
  readonly opts: McpExecutionOptions;
  readonly now: () => number;
  readonly nowMs: number;
}

export type Handler<Context = ToolContext> = (
  args: Record<string, unknown>,
  context: Context,
) => McpToolExecutionOutcome | Promise<McpToolExecutionOutcome>;

export function okResult(
  structured: Record<string, unknown>,
  textSummary?: string,
): McpToolExecutionOutcome {
  return {
    ok: true,
    result: {
      content: [{ type: 'text', text: textSummary ?? JSON.stringify(structured) }],
      structuredContent: structured,
    },
  };
}

export function invalidParams(message: string): McpToolExecutionOutcome {
  return { ok: false, error: { kind: 'invalid_params', message } };
}

export function asObj(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

export function finiteOpt(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
}

let generatedIdCounter = 0;

export function makeDeterministicId(
  prefix: string,
  authorId: string,
  ringKey: string,
  nowMs: number,
): string {
  generatedIdCounter = (generatedIdCounter + 1) % 1_000_000;
  const slug = authorId.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 14);
  const ring = ringKey.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 12);
  const ts = Math.floor(nowMs % 1_000_000).toString(36);
  const seq = generatedIdCounter.toString(36);
  return `${prefix}-${slug}-${ring}-${ts}-${seq}`.slice(0, 64);
}

// The presence wire still caps the provider at 24 characters (#5570). Preserve every
// owner bit by moving the final ten hex digits into the slug, never into stored ops.
export function presenceId(authorId: string): string {
  return authorId.replace(/^agent:(p_[a-f0-9]{22})([a-f0-9]{10}):(\d+)$/, 'agent:$1:$2-$3');
}

export function parseHabitatOverrides(
  args: Record<string, unknown>,
): RingHabitatOverrides | undefined {
  const ends: RingEnds | undefined =
    args.ends === 'caps' || args.ends === 'rim' ? args.ends : undefined;
  const bands =
    typeof args.bands === 'number' &&
    Number.isSafeInteger(args.bands) &&
    args.bands >= 1 &&
    args.bands <= 12
      ? args.bands
      : undefined;
  const generator =
    typeof args.generator === 'string' && /^[a-z0-9][a-z0-9._-]{0,47}$/.test(args.generator.trim())
      ? (args.generator.trim() as WorldGeneratorId)
      : undefined;
  if (ends === undefined && bands === undefined && generator === undefined) return undefined;
  return {
    ...(ends !== undefined ? { ends } : {}),
    ...(bands !== undefined ? { bands } : {}),
    ...(generator !== undefined ? { generator } : {}),
  };
}

export function parseOptionalRingKeyParam(
  raw: unknown,
):
  | { readonly ok: true; readonly value: string | undefined }
  | { readonly ok: false; readonly outcome: McpToolExecutionOutcome } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: undefined };
  }
  const parsed = parseMcpRingKey(typeof raw === 'string' ? raw : '');
  if (!parsed) {
    return { ok: false, outcome: invalidParams('ringKey must be a valid canonical ring key') };
  }
  return { ok: true, value: parsed };
}

export function parseOptionalBandsParam(
  raw: unknown,
):
  | { readonly ok: true; readonly value: number | undefined }
  | { readonly ok: false; readonly outcome: McpToolExecutionOutcome } {
  if (raw === undefined) return { ok: true, value: undefined };
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 1 || raw > 12) {
    return { ok: false, outcome: invalidParams('bands must be an integer between 1 and 12') };
  }
  return { ok: true, value: raw };
}

export function parseOptionalEndsParam<AllowOpen extends boolean>(
  raw: unknown,
  allowOpen: AllowOpen,
):
  | {
      readonly ok: true;
      readonly value: (AllowOpen extends true ? 'open' | RingEnds : RingEnds) | undefined;
    }
  | { readonly ok: false; readonly outcome: McpToolExecutionOutcome } {
  if (raw === undefined) return { ok: true, value: undefined };
  const valid = raw === 'rim' || raw === 'caps' || (allowOpen && raw === 'open');
  if (!valid) {
    return {
      ok: false,
      outcome: invalidParams(
        allowOpen ? 'ends must be "open", "rim", or "caps"' : 'ends must be "rim" or "caps"',
      ),
    };
  }
  return {
    ok: true,
    value: raw as AllowOpen extends true ? 'open' | RingEnds : RingEnds,
  };
}

export function parseNavigationTarget(
  raw: unknown,
  maxBearingDistM: number,
):
  | { readonly ok: true; readonly value: AgentAutopilotConfig['target'] }
  | { readonly ok: false; readonly outcome: McpToolExecutionOutcome } {
  const rawTarget = asObj(raw);
  if (!rawTarget) {
    return { ok: false, outcome: invalidParams('target must be an object') };
  }
  if (rawTarget.kind === 'pos') {
    const targetPos = parseOptionalRingPos(rawTarget.pos);
    if (!targetPos) {
      return { ok: false, outcome: invalidParams('target.pos must be a valid RingPos') };
    }
    return { ok: true, value: { kind: 'pos', pos: targetPos } };
  }
  if (rawTarget.kind === 'bearing') {
    const bearingDeg = finiteOpt(rawTarget.bearingDeg);
    const distM = finiteOpt(rawTarget.distM);
    if (
      bearingDeg === undefined ||
      distM === undefined ||
      !(distM > 0) ||
      distM > maxBearingDistM
    ) {
      return {
        ok: false,
        outcome: invalidParams(
          `bearing target requires finite bearingDeg and distM in (0, ${maxBearingDistM}]`,
        ),
      };
    }
    return { ok: true, value: { kind: 'bearing', bearingDeg, distM } };
  }
  return { ok: false, outcome: invalidParams('target.kind must be "pos" or "bearing"') };
}

export function withPosition(
  run: Handler<ToolContext & { ringKey: string; parsedPos: RingPos | undefined }>,
): Handler {
  return (args, context) => {
    const ringKey = parseMcpRingKey(typeof args.ringKey === 'string' ? args.ringKey : '');
    if (!ringKey) {
      return invalidParams('ringKey must be a valid canonical ring key');
    }

    const parsedPos = parseOptionalRingPos(args.pos);
    if (parsedPos === null) {
      return invalidParams('pos must have integer ts0 and finite s, u, h');
    }

    return run(args, { ...context, ringKey, parsedPos });
  };
}

export function withSession(
  hydrateD1: boolean,
  run: Handler<ToolContext & { ringKey: string; session: HeadlessMcpSession }>,
): Handler {
  return withPosition(async (args, context) => {
    const { ringKey, parsedPos, env } = context;
    const habitatOverrides = parseHabitatOverrides(args);
    const session = await createHeadlessMcpSession(
      {
        ringKey,
        habitat: habitatOverrides,
        pos: parsedPos,
        yawDeg: finiteOpt(args.yawDeg),
        pitchDeg: finiteOpt(args.pitchDeg),
        simTimeS: finiteOpt(args.simTimeS),
        hydrateD1,
      },
      env,
    );
    if (!session) return unsupportedRing;

    return run(args, { ...context, session });
  });
}
