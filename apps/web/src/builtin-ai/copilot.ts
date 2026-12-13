// Lazy on-device Natural-Language Flight Copilot wrapper (#4801, folded into the shared
// on-device sidekick brain in #4877 / Design 39 SK7 so there is one model path and one
// validated tool boundary with zero parallel LanguageModel sessions).
import {
  type BrainCapability,
  type BrainToolSet,
  createOnDeviceBrain,
  type ToolCall,
} from '../sidekick/brain/index.ts';
import { getLanguageModelAvailability, sanitizeBuiltinAiText } from './capabilities.ts';
import type {
  BuiltinAiAvailability,
  BuiltinAiDownloadProgress,
  BuiltinAiEnvironment,
} from './types.ts';

export const ALLOWED_FLIGHT_COPILOT_TOOLS = [
  'arcward_observe_surroundings',
  'arcward_scout_for',
  'arcward_move_to',
  'arcward_set_locomotion',
  'arcward_plan_route',
  'arcward_get_world_catalog',
  'arcward_world_catalog',
] as const;

export type FlightCopilotToolName = (typeof ALLOWED_FLIGHT_COPILOT_TOOLS)[number];

const LEGACY_ALLOWED_TOOL_SET = new Set<string>(ALLOWED_FLIGHT_COPILOT_TOOLS);
const ALLOWED_MODES = ['walk', 'glide', 'fly'] as const;
const ALLOWED_MODES_SET = new Set<string>(ALLOWED_MODES);
/** Real WebMCP `arcward_scout_for` goals (`apps/web/src/webmcp/tools.ts`). */
const WEBMCP_SCOUT_GOALS = [
  'overlook',
  'waterfall',
  'ruin',
  'transit',
  'rim_cascade',
  'nearest_explorer',
] as const;
/** Legacy parser-only goal names kept separate from executable WebMCP validation. */
const LEGACY_PARSER_GOALS = new Set<string>([
  ...WEBMCP_SCOUT_GOALS,
  'landmark',
  'water',
  'ridge',
  'canyon',
  'beacon',
  'shelter',
]);
const MAX_PROMPT_CHARS = 500;
const COPILOT_OWNER_ID = 'pilot';

export interface FlightCopilotCommand {
  readonly tool: FlightCopilotToolName;
  readonly args: Readonly<Record<string, string | number | boolean>>;
  readonly rationale: string;
}

export type FlightCopilotPlanResult =
  | {
      readonly ok: true;
      readonly command: FlightCopilotCommand;
      readonly availability: BuiltinAiAvailability;
    }
  | {
      readonly ok: false;
      readonly reason: 'unavailable' | 'empty' | 'invalid-plan' | 'aborted' | 'disposed' | 'error';
      readonly availability: BuiltinAiAvailability;
      readonly error?: string;
    };

export interface CreateFlightCopilotOptions {
  readonly env?: BuiltinAiEnvironment | null;
  readonly onDownloadProgress?: (progress: BuiltinAiDownloadProgress) => void;
}

export interface FlightCopilotController {
  availability(): Promise<BuiltinAiAvailability>;
  planPrompt(
    prompt: string,
    opts?: {
      readonly context?: string;
      readonly signal?: AbortSignal;
    },
  ): Promise<FlightCopilotPlanResult>;
  dispose(): void;
}

/** Executable Flight Copilot capabilities aligned with WebMCP (`read` + `self` only). */
const FLIGHT_COPILOT_CAPABILITIES: readonly BrainCapability[] = [
  {
    name: 'arcward_observe_surroundings',
    summary: 'Inspect nearby terrain, landmarks, and explorers around the player.',
    tags: ['observe', 'radar', 'surroundings', 'look'],
    surfaces: ['sidekick', 'webmcp'],
    effect: 'read',
    budget: { perMinute: 30 },
    input: {
      type: 'object',
      properties: { radiusM: { type: 'number', minimum: 50, maximum: 10_000 } },
      additionalProperties: false,
    },
  },
  {
    name: 'arcward_scout_for',
    summary: 'Scout nearby destinations matching a valid WebMCP scout goal.',
    tags: ['scout', 'find', 'search', 'waterfall', 'overlook', 'ruin', 'transit'],
    surfaces: ['sidekick', 'webmcp'],
    effect: 'read',
    budget: { perMinute: 20 },
    input: {
      type: 'object',
      properties: {
        goal: { type: 'string', enum: WEBMCP_SCOUT_GOALS },
        radiusM: { type: 'number', minimum: 100, maximum: 15_000 },
      },
      required: ['goal'],
      additionalProperties: false,
    },
  },
  {
    name: 'arcward_move_to',
    summary: 'Move or fly the player toward bounded ring coordinates.',
    tags: ['move', 'fly', 'glide', 'walk', 'travel', 'go'],
    surfaces: ['sidekick', 'webmcp'],
    effect: 'self',
    budget: { perMinute: 20 },
    input: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ALLOWED_MODES },
        durationS: { type: 'number', minimum: 1, maximum: 30 },
        s: { type: 'number', minimum: -1_000_000_000, maximum: 1_000_000_000 },
        u: { type: 'number', minimum: -1_000_000_000, maximum: 1_000_000_000 },
        h: { type: 'number', minimum: -500, maximum: 120_000 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'arcward_set_locomotion',
    summary: 'Switch player locomotion mode between walk, glide, and fly.',
    tags: ['locomotion', 'mode', 'walk', 'glide', 'fly'],
    surfaces: ['sidekick', 'webmcp'],
    effect: 'self',
    budget: { perMinute: 30 },
    input: {
      type: 'object',
      properties: { mode: { type: 'string', enum: ALLOWED_MODES } },
      required: ['mode'],
      additionalProperties: false,
    },
  },
  {
    name: 'arcward_plan_route',
    summary: 'Plan a sightseeing route across the current ring.',
    tags: ['route', 'plan', 'path', 'sightseeing'],
    surfaces: ['sidekick', 'webmcp'],
    effect: 'read',
    budget: { perMinute: 20 },
    input: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'arcward_get_world_catalog',
    aliases: ['arcward_world_catalog'],
    summary: 'List registered world generators and active habitat metadata.',
    tags: ['catalog', 'worlds', 'generators', 'habitat'],
    surfaces: ['sidekick', 'webmcp'],
    effect: 'read',
    budget: { perMinute: 30 },
    input: { type: 'object', properties: {}, additionalProperties: false },
  },
];

const COPILOT_CONTEXT_PACK = FLIGHT_COPILOT_CAPABILITIES.map((c) => c.name);
const EXECUTABLE_TOOL_SET = new Set<string>(COPILOT_CONTEXT_PACK);

const COPILOT_SYSTEM_PROMPT = [
  'You translate user flight and sightseeing wishes on an Open Ring / Island Three / Deep Cylinder world into ONE bounded JSON tool call.',
  `Allowed tools: ${COPILOT_CONTEXT_PACK.join(', ')}.`,
  'Respond ONLY with JSON matching {"tool":"<allowed>","args":{...},"rationale":"short note"}.',
  `For arcward_scout_for set goal in [${WEBMCP_SCOUT_GOALS.map((g) => `"${g}"`).join(',')}] and radiusM in [100,15000].`,
  'For arcward_move_to set mode in ["walk","glide","fly"], durationS in [1,30], and finite target {s,u,h}.',
  'For arcward_set_locomotion set mode in ["walk","glide","fly"].',
].join(' ');

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] ?? trimmed).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(candidate.slice(start, end + 1));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function ownVal(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function clampFinite(val: unknown, min: number, max: number): number | null {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  return Math.max(min, Math.min(max, val));
}

function sanitizeArgsForTool(
  tool: FlightCopilotToolName,
  rawArgs: Record<string, unknown>,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (tool === 'arcward_scout_for') {
    const goal = ownVal(rawArgs, 'goal');
    if (typeof goal === 'string' && LEGACY_PARSER_GOALS.has(goal)) out.goal = goal;
    const radiusM = clampFinite(ownVal(rawArgs, 'radiusM'), 100, 15_000);
    if (radiusM !== null) out.radiusM = radiusM;
    return out;
  }
  if (tool === 'arcward_move_to') {
    const mode = ownVal(rawArgs, 'mode');
    if (typeof mode === 'string' && ALLOWED_MODES_SET.has(mode)) out.mode = mode;
    const durationS = clampFinite(ownVal(rawArgs, 'durationS'), 1, 30);
    if (durationS !== null) out.durationS = durationS;
    const s = clampFinite(ownVal(rawArgs, 's'), -1_000_000_000, 1_000_000_000);
    const u = clampFinite(ownVal(rawArgs, 'u'), -1_000_000_000, 1_000_000_000);
    const h = clampFinite(ownVal(rawArgs, 'h'), -500, 120_000);
    if (s !== null) out.s = s;
    if (u !== null) out.u = u;
    if (h !== null) out.h = h;
    return out;
  }
  if (tool === 'arcward_set_locomotion') {
    const mode = ownVal(rawArgs, 'mode');
    if (typeof mode === 'string' && ALLOWED_MODES_SET.has(mode)) out.mode = mode;
    return out;
  }
  if (tool === 'arcward_observe_surroundings') {
    const radiusM = clampFinite(ownVal(rawArgs, 'radiusM'), 50, 10_000);
    if (radiusM !== null) out.radiusM = radiusM;
    return out;
  }
  return out;
}

/**
 * Legacy parser for raw JSON output produced by an on-device `LanguageModel` session.
 * Preserved for backwards compatibility separately from executable WebMCP capability validation.
 */
export function parseFlightCopilotResponse(raw: string): FlightCopilotCommand | null {
  const obj = extractJsonObject(raw);
  if (!obj) return null;
  const toolVal = ownVal(obj, 'tool');
  if (typeof toolVal !== 'string' || !LEGACY_ALLOWED_TOOL_SET.has(toolVal)) return null;
  const tool = toolVal as FlightCopilotToolName;
  const argsRaw = ownVal(obj, 'args');
  const argsObj =
    argsRaw && typeof argsRaw === 'object' && !Array.isArray(argsRaw)
      ? (argsRaw as Record<string, unknown>)
      : {};
  const rationaleRaw = ownVal(obj, 'rationale');
  const rationale =
    typeof rationaleRaw === 'string' ? sanitizeBuiltinAiText(rationaleRaw).slice(0, 160) : '';
  return {
    tool,
    args: sanitizeArgsForTool(tool, argsObj),
    rationale,
  };
}

function toPrimitiveArgs(
  raw: Readonly<Record<string, unknown>>,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const key of Object.keys(raw)) {
    const val = raw[key];
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      out[key] = val;
    }
  }
  return out;
}

function toFlightCopilotCommand(calls: readonly ToolCall[]): FlightCopilotCommand | null {
  const action = calls.find((c) => c.effect !== 'reply' && EXECUTABLE_TOOL_SET.has(c.tool));
  if (!action) return null;
  const say = calls.find((c) => c.tool === 'sidekick_say');
  const rawRationale = say && typeof say.args.text === 'string' ? say.args.text : '';
  return {
    tool: action.tool as FlightCopilotToolName,
    args: toPrimitiveArgs(action.args),
    rationale: sanitizeBuiltinAiText(rawRationale).slice(0, 160),
  };
}

export function createFlightCopilot(
  opts: CreateFlightCopilotOptions = {},
): FlightCopilotController {
  let disposed = false;
  let seq = 0;
  let lastBrainError: unknown = null;

  const brain = createOnDeviceBrain({
    ...(opts.env !== undefined ? { env: opts.env } : {}),
    ...(opts.onDownloadProgress ? { onDownloadProgress: opts.onDownloadProgress } : {}),
    systemPrompt: COPILOT_SYSTEM_PROMPT,
    onError: (err) => {
      lastBrainError = err;
    },
  });

  const copilotToolSet: BrainToolSet = {
    ownerId: COPILOT_OWNER_ID,
    capabilities: FLIGHT_COPILOT_CAPABILITIES,
    contextPack: COPILOT_CONTEXT_PACK,
    allowedEffects: ['read', 'self'],
  };

  return {
    availability() {
      if (disposed) return Promise.resolve('unavailable');
      return brain.availability();
    },

    async planPrompt(prompt, callOpts = {}): Promise<FlightCopilotPlanResult> {
      if (disposed) {
        return { ok: false, reason: 'disposed', availability: 'unavailable' };
      }
      if (callOpts.signal?.aborted) {
        return { ok: false, reason: 'aborted', availability: 'unavailable' };
      }
      const cleaned = typeof prompt === 'string' ? sanitizeBuiltinAiText(prompt) : '';
      if (!cleaned) {
        return { ok: false, reason: 'empty', availability: 'unavailable' };
      }
      const avail = await getLanguageModelAvailability(undefined, opts.env);
      if (disposed) {
        return { ok: false, reason: 'disposed', availability: 'unavailable' };
      }
      if (avail === 'unavailable') {
        return { ok: false, reason: 'unavailable', availability: avail };
      }

      lastBrainError = null;
      const card = callOpts.context ? sanitizeBuiltinAiText(callOpts.context).slice(0, 300) : '';
      const calls = await brain.plan(
        {
          kind: 'command',
          ownerId: COPILOT_OWNER_ID,
          commandId: `copilot-${++seq}`,
          text: cleaned.slice(0, MAX_PROMPT_CHARS),
        },
        card,
        copilotToolSet,
        null,
        {
          ...(callOpts.signal ? { signal: callOpts.signal } : {}),
          maxRounds: 2,
          maxToolCalls: 2,
        },
      );

      if (disposed) {
        return { ok: false, reason: 'disposed', availability: avail };
      }
      if (callOpts.signal?.aborted) {
        return { ok: false, reason: 'aborted', availability: avail };
      }
      if (lastBrainError !== null) {
        const err = lastBrainError;
        lastBrainError = null;
        if (err instanceof Error && err.name === 'AbortError') {
          return { ok: false, reason: 'aborted', availability: avail };
        }
        return {
          ok: false,
          reason: 'error',
          availability: avail,
          error: err instanceof Error ? err.message : 'LanguageModel failed',
        };
      }

      const command = toFlightCopilotCommand(calls);
      if (!command) {
        return { ok: false, reason: 'invalid-plan', availability: avail };
      }
      return { ok: true, command, availability: avail };
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      brain.dispose();
    },
  };
}
