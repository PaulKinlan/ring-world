// Lazy on-device Natural-Language Flight Copilot wrapper over Chrome `LanguageModel` (#4801).
// Translates short user prompts into bounded calls to Arcward's existing WebMCP tools without
// trusting arbitrary unvalidated model output.
import {
  attachDownloadMonitor,
  getLanguageModelAvailability,
  resolveLanguageModelApi,
  sanitizeBuiltinAiText,
} from './capabilities.ts';
import type {
  BuiltinAiAvailability,
  BuiltinAiDownloadProgress,
  BuiltinAiEnvironment,
  LanguageModelSessionLike,
} from './types.ts';

export const ALLOWED_FLIGHT_COPILOT_TOOLS = [
  'arcward_observe_surroundings',
  'arcward_scout_for',
  'arcward_move_to',
  'arcward_set_locomotion',
  'arcward_plan_route',
  'arcward_world_catalog',
] as const;

export type FlightCopilotToolName = (typeof ALLOWED_FLIGHT_COPILOT_TOOLS)[number];

const ALLOWED_TOOL_SET = new Set<string>(ALLOWED_FLIGHT_COPILOT_TOOLS);
const ALLOWED_MODES = new Set<string>(['walk', 'glide', 'fly']);
const ALLOWED_GOALS = new Set<string>([
  'landmark',
  'water',
  'ridge',
  'canyon',
  'beacon',
  'shelter',
]);
const MAX_PROMPT_CHARS = 500;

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

const COPILOT_SYSTEM_PROMPT = [
  'You translate user flight and sightseeing wishes on an Open Ring / Island Three / Deep Cylinder world into ONE bounded JSON tool call.',
  `Allowed tools: ${ALLOWED_FLIGHT_COPILOT_TOOLS.join(', ')}.`,
  'Respond ONLY with JSON matching {"tool":"<allowed>","args":{...},"rationale":"short note"}.',
  'For arcward_scout_for set goal in ["landmark","water","ridge","canyon","beacon","shelter"] and radiusM in [100,15000].',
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
    if (typeof goal === 'string' && ALLOWED_GOALS.has(goal)) out.goal = goal;
    const radiusM = clampFinite(ownVal(rawArgs, 'radiusM'), 100, 15_000);
    if (radiusM !== null) out.radiusM = radiusM;
    return out;
  }
  if (tool === 'arcward_move_to') {
    const mode = ownVal(rawArgs, 'mode');
    if (typeof mode === 'string' && ALLOWED_MODES.has(mode)) out.mode = mode;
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
    if (typeof mode === 'string' && ALLOWED_MODES.has(mode)) out.mode = mode;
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
 * Validates and bounds raw JSON output produced by an on-device `LanguageModel` session.
 */
export function parseFlightCopilotResponse(raw: string): FlightCopilotCommand | null {
  const obj = extractJsonObject(raw);
  if (!obj) return null;
  const toolVal = ownVal(obj, 'tool');
  if (typeof toolVal !== 'string' || !ALLOWED_TOOL_SET.has(toolVal)) return null;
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

export function createFlightCopilot(
  opts: CreateFlightCopilotOptions = {},
): FlightCopilotController {
  let disposed = false;
  let session: LanguageModelSessionLike | null = null;
  let pendingCreate: Promise<LanguageModelSessionLike | null> | null = null;

  const ensureSession = async (signal?: AbortSignal): Promise<LanguageModelSessionLike | null> => {
    if (disposed) return null;
    if (session) return session;
    if (pendingCreate) return pendingCreate;

    const api = resolveLanguageModelApi(opts.env);
    if (!api) return null;

    pendingCreate = api
      .create({
        initialPrompts: [{ role: 'system', content: COPILOT_SYSTEM_PROMPT }],
        systemPrompt: COPILOT_SYSTEM_PROMPT,
        ...(signal ? { signal } : {}),
        ...(opts.onDownloadProgress
          ? { monitor: attachDownloadMonitor(opts.onDownloadProgress) }
          : {}),
      })
      .then((created) => {
        if (disposed) {
          try {
            created?.destroy?.();
          } catch {
            // Ignore teardown error after early dispose.
          }
          return null;
        }
        session = created;
        return created;
      })
      .finally(() => {
        pendingCreate = null;
      });
    return pendingCreate;
  };

  return {
    availability() {
      if (disposed) return Promise.resolve('unavailable');
      return getLanguageModelAvailability(undefined, opts.env);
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

      try {
        const activeSession = await ensureSession(callOpts.signal);
        if (disposed) {
          return { ok: false, reason: 'disposed', availability: avail };
        }
        if (!activeSession) {
          return { ok: false, reason: 'unavailable', availability: 'unavailable' };
        }
        const combined = callOpts.context
          ? `Context: ${sanitizeBuiltinAiText(callOpts.context).slice(0, 300)}\nRequest: ${cleaned.slice(0, MAX_PROMPT_CHARS)}`
          : cleaned.slice(0, MAX_PROMPT_CHARS);
        const raw = await activeSession.prompt(combined, {
          ...(callOpts.signal ? { signal: callOpts.signal } : {}),
        });
        if (disposed) {
          return { ok: false, reason: 'disposed', availability: avail };
        }
        const parsed = parseFlightCopilotResponse(raw);
        if (!parsed) {
          return { ok: false, reason: 'invalid-plan', availability: avail };
        }
        return { ok: true, command: parsed, availability: avail };
      } catch (err: unknown) {
        if (callOpts.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
          return { ok: false, reason: 'aborted', availability: avail };
        }
        return {
          ok: false,
          reason: 'error',
          availability: avail,
          error: err instanceof Error ? err.message : 'LanguageModel failed',
        };
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      const active = session;
      session = null;
      try {
        active?.destroy?.();
      } catch {
        // Ignore teardown failures on torn-down AI sessions.
      }
    },
  };
}
