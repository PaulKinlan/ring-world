// Security policy, tool-search filtering, argument validation, and per-minute budget tracking
// for the on-device sidekick brain (Design 39 §§2, 9; Threat Model 40 A1.1-A1.3; #4877).
import { sanitizeBuiltinAiText } from '../../builtin-ai/capabilities.ts';
import type {
  BrainCapability,
  BrainCapabilityEffect,
  BrainCapabilitySummary,
  BrainInputSchema,
  BrainSchema,
  BrainToolSet,
  BrainValidation,
  PromptApiToolDeclaration,
  SidekickPlanEvent,
} from './types.ts';

const MAX_QUERY_LEN = 256;
const MAX_SAY_LEN = 240;
const MAX_WIDTH = 128;
const MAX_NODES = 2_048;
const MAX_UNITS = 16_384;
const ONE_MINUTE_MS = 60_000;

export const META_TOOL_NAMES = {
  find: 'find_tools',
  use: 'use_tool',
  say: 'sidekick_say',
} as const;

const SIDEKICK_META_TOOLS: readonly PromptApiToolDeclaration[] = [
  {
    name: META_TOOL_NAMES.find,
    description: 'Find up to five available tools and their input schemas.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: MAX_QUERY_LEN },
        limit: { type: 'integer', minimum: 1, maximum: 5 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: META_TOOL_NAMES.use,
    description: 'Ask to run a discovered tool with its arguments.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 128 },
        args: { type: 'object', properties: {} },
      },
      required: ['name', 'args'],
      additionalProperties: false,
    },
  },
  {
    name: META_TOOL_NAMES.say,
    description: 'Reply to the player.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', minLength: 1, maxLength: MAX_SAY_LEN } },
      required: ['text'],
      additionalProperties: false,
    },
  },
];

export interface FrozenPlanPolicy {
  readonly ownerId: string;
  readonly commandId?: string;
  readonly sharedWorld: boolean;
  readonly permitted: ReadonlyMap<string, BrainCapability>;
  readonly aliasToCanonical: ReadonlyMap<string, string>;
  readonly contextPack: readonly BrainCapability[];
  readonly searchFn?: BrainToolSet['search'];
  readonly validateFn?: BrainToolSet['validateArgs'];
}

const DEFAULT_PRIVATE_EFFECTS: readonly BrainCapabilityEffect[] = [
  'read',
  'self',
  'sidekick',
  'world-edit',
];
const SHARED_EVENT_ONLY_EFFECTS = new Set<BrainCapabilityEffect>(['read', 'self', 'sidekick']);

/**
 * Freezes permitted capabilities strictly from authenticated owner input BEFORE any scene picture
 * or model output is read (Design 39 §9.1 & §9.3).
 */
export function freezePlanPolicy(
  event: SidekickPlanEvent,
  tools: BrainToolSet,
): FrozenPlanPolicy | null {
  const ownerId = typeof tools.ownerId === 'string' ? tools.ownerId.trim() : '';
  const eventOwner = typeof event.ownerId === 'string' ? event.ownerId.trim() : '';
  if (!ownerId || ownerId !== eventOwner) return null;

  const sharedWorld = tools.sharedWorld === true;
  const hasOwnerCommand = event.kind === 'command' && event.commandId.trim().length > 0;
  const requestedEffects = new Set<BrainCapabilityEffect>(
    tools.allowedEffects ?? DEFAULT_PRIVATE_EFFECTS,
  );
  const effectiveEffects = new Set<BrainCapabilityEffect>();
  for (const eff of requestedEffects) {
    // 39 §9.3: On shared worlds, world-edit and social actions must trace to an owner command.
    if (sharedWorld && !hasOwnerCommand && !SHARED_EVENT_ONLY_EFFECTS.has(eff)) continue;
    effectiveEffects.add(eff);
  }

  const permitted = new Map<string, BrainCapability>();
  const aliasToCanonical = new Map<string, string>();
  for (const cap of tools.capabilities) {
    if (!cap.name.trim()) continue;
    if (cap.surfaces && !cap.surfaces.includes('sidekick')) continue;
    if (!effectiveEffects.has(cap.effect)) continue;
    if (!Number.isSafeInteger(cap.budget.perMinute) || cap.budget.perMinute < 1) continue;
    if (permitted.has(cap.name)) continue;
    permitted.set(cap.name, cap);
    aliasToCanonical.set(cap.name, cap.name);
    for (const alias of cap.aliases ?? []) {
      if (alias.trim() && !aliasToCanonical.has(alias)) {
        aliasToCanonical.set(alias, cap.name);
      }
    }
  }

  const contextPack: BrainCapability[] = [];
  const seenPack = new Set<string>();
  for (const name of tools.contextPack ?? []) {
    const canonical = aliasToCanonical.get(name);
    if (!canonical || seenPack.has(canonical)) continue;
    const cap = permitted.get(canonical);
    if (!cap) continue;
    seenPack.add(canonical);
    contextPack.push(cap);
  }

  const commandId = typeof event.commandId === 'string' ? event.commandId.trim() : '';

  return {
    ownerId,
    ...(commandId ? { commandId } : {}),
    sharedWorld,
    permitted,
    aliasToCanonical,
    contextPack,
    ...(tools.search ? { searchFn: tools.search } : {}),
    ...(tools.validateArgs ? { validateFn: tools.validateArgs } : {}),
  };
}

export function buildPromptToolDeclarations(
  policy: FrozenPlanPolicy,
): readonly PromptApiToolDeclaration[] {
  const out: PromptApiToolDeclaration[] = [...SIDEKICK_META_TOOLS];
  for (const cap of policy.contextPack) {
    out.push({ name: cap.name, description: cap.summary, inputSchema: cap.input });
  }
  return out;
}

export function buildJsonFallbackConstraint(policy: FrozenPlanPolicy): Record<string, unknown> {
  const names = [
    META_TOOL_NAMES.find,
    META_TOOL_NAMES.use,
    META_TOOL_NAMES.say,
    ...policy.contextPack.map((c) => c.name),
  ];
  return {
    type: 'object',
    properties: {
      tool: { type: 'string', enum: names },
      args: { type: 'object' },
      rationale: { type: 'string' },
    },
    required: ['tool', 'args'],
    additionalProperties: false,
  };
}

function tokenizeWords(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

/**
 * Searches ONLY inside the frozen permitted capabilities (never widens permissions).
 */
export function searchPermittedTools(
  policy: FrozenPlanPolicy,
  query: string,
  limit = 5,
): BrainCapabilitySummary[] {
  if (typeof query !== 'string' || query.trim().length === 0 || query.length > MAX_QUERY_LEN) {
    return [];
  }
  const maxResults = Number.isFinite(limit) ? Math.max(1, Math.min(5, Math.floor(limit))) : 5;

  if (policy.searchFn) {
    const raw = policy.searchFn(query, maxResults);
    const filtered: BrainCapabilitySummary[] = [];
    for (const hit of raw) {
      const canonical = policy.aliasToCanonical.get(hit.name);
      const cap = canonical ? policy.permitted.get(canonical) : undefined;
      if (!cap) continue;
      filtered.push({ name: cap.name, summary: cap.summary, input: cap.input });
      if (filtered.length >= maxResults) break;
    }
    return filtered;
  }

  const queryWords = tokenizeWords(query);
  if (queryWords.size === 0) return [];
  const scored: Array<{ cap: BrainCapability; score: number }> = [];
  for (const cap of policy.permitted.values()) {
    let score = 0;
    const nameWords = tokenizeWords(cap.name);
    const tagWords = tokenizeWords(cap.tags.join(' '));
    const summaryWords = tokenizeWords(cap.summary);
    for (const w of queryWords) {
      if (nameWords.has(w)) score += 4;
      else if (tagWords.has(w)) score += 2;
      else if (summaryWords.has(w)) score += 1;
    }
    if (score > 0) scored.push({ cap, score });
  }
  scored.sort((a, b) => b.score - a.score || (a.cap.name < b.cap.name ? -1 : 1));
  return scored
    .slice(0, maxResults)
    .map(({ cap }) => ({ name: cap.name, summary: cap.summary, input: cap.input }));
}

function fail(path: string): never {
  throw new TypeError(`Invalid argument at ${path}`);
}

interface CleanBudget {
  nodes: number;
  units: number;
}

function cleanValue(
  schema: BrainSchema | undefined,
  value: unknown,
  path: string,
  depth: number,
  budget: CleanBudget,
): unknown {
  budget.nodes -= 1;
  if (depth > 24 || budget.nodes < 0) fail(path);
  const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  if (schema && (schema.type === 'integer' ? !Number.isInteger(value) : schema.type !== kind)) {
    fail(path);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail(path);
    let min = schema?.minimum ?? -Infinity;
    let max = schema?.maximum ?? Infinity;
    if (schema?.type === 'integer') {
      min = Math.ceil(min);
      max = Math.floor(max);
    }
    if (min > max) fail(path);
    value = Math.min(max, Math.max(min, value));
  } else if (typeof value === 'string') {
    budget.units -= value.length;
    if (budget.units < 0) fail(path);
    if (schema?.minLength !== undefined || schema?.maxLength !== undefined) {
      const len = [...value].length;
      if (len < (schema.minLength ?? 0) || len > (schema.maxLength ?? Infinity)) fail(path);
    }
  } else if (Array.isArray(value)) {
    if (
      schema?.enum ||
      value.length > MAX_WIDTH ||
      value.length < (schema?.minItems ?? 0) ||
      value.length > (schema?.maxItems ?? Infinity)
    ) {
      fail(path);
    }
    const out: unknown[] = [];
    for (let i = 0; i < value.length; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(value, i);
      if (!desc || !Object.hasOwn(desc, 'value')) fail(`${path}[${i}]`);
      out.push(cleanValue(schema?.items, desc.value, `${path}[${i}]`, depth + 1, budget));
    }
    return out;
  } else if (value !== null && typeof value === 'object') {
    if (schema?.enum) fail(path);
    const out: Record<string, unknown> = Object.create(null);
    const keys = Object.keys(value);
    if (keys.length > MAX_WIDTH) fail(path);
    const fields = schema?.properties;
    for (const key of keys) {
      if (key === '__proto__' || key === 'prototype' || key === 'constructor') continue;
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (!desc || !Object.hasOwn(desc, 'value') || !desc.enumerable) fail(`${path}.${key}`);
      const field = fields && Object.hasOwn(fields, key) ? fields[key] : undefined;
      if (!field && schema?.additionalProperties === false) fail(`${path}.${key}`);
      out[key] = cleanValue(field, desc.value, `${path}.${key}`, depth + 1, budget);
    }
    for (const req of schema?.required ?? []) {
      if (!Object.hasOwn(out, req)) fail(`${path}.${req}`);
    }
    return out;
  } else if (value !== null && typeof value !== 'boolean') {
    fail(path);
  }
  if (schema?.enum && !schema.enum.some((item) => item === value)) fail(path);
  return value;
}

export function validateToolArgs(
  policy: FrozenPlanPolicy,
  cap: { readonly input: BrainInputSchema },
  raw: unknown,
): BrainValidation {
  if (policy.validateFn) return policy.validateFn(cap, raw);
  try {
    const cleaned = cleanValue(cap.input, raw, 'args', 0, {
      nodes: MAX_NODES,
      units: MAX_UNITS,
    }) as Record<string, unknown>;
    return { ok: true, args: cleaned };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof TypeError ? err.message : 'Invalid arguments' };
  }
}

export function sanitizeSayText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = sanitizeBuiltinAiText(raw).slice(0, MAX_SAY_LEN);
  return cleaned.length > 0 ? cleaned : null;
}

export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] ?? trimmed).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(candidate.slice(start, end + 1));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const safe: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(parsed as Record<string, unknown>)) {
      if (key === '__proto__' || key === 'prototype' || key === 'constructor') continue;
      safe[key] = (parsed as Record<string, unknown>)[key];
    }
    return safe;
  } catch {
    return null;
  }
}

/** Tracks per-capability per-minute call budgets across plans in a session. */
export class CapabilityBudgetTracker {
  private readonly history = new Map<string, number[]>();

  consume(name: string, perMinute: number, nowMs: number): boolean {
    const cutoff = nowMs - ONE_MINUTE_MS;
    const prev = this.history.get(name) ?? [];
    const recent = prev.filter((t) => t > cutoff);
    if (recent.length >= perMinute) {
      this.history.set(name, recent);
      return false;
    }
    recent.push(nowMs);
    this.history.set(name, recent);
    return true;
  }

  clear(): void {
    this.history.clear();
  }
}
