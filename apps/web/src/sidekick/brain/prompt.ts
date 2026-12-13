// Pure prompt formatting, response parsing, and multimodal image shaping helpers for the
// on-device sidekick brain (#4877). Keeps `index.ts` focused on session lifecycle & planning.
import { sanitizeBuiltinAiText } from '../../builtin-ai/capabilities.ts';
import {
  extractJsonObject,
  type FrozenPlanPolicy,
  META_TOOL_NAMES,
  sanitizeSayText,
} from './policy.ts';
import type {
  PromptApiContentPart,
  PromptApiResult,
  PromptApiToolCallPart,
  SidekickPlanEvent,
  SidekickPlanImage,
} from './types.ts';

const MAX_CARD_CHARS = 2_400;
const MAX_COMMAND_CHARS = 500;

export const DEFAULT_SYSTEM_PROMPT = [
  'You are the Arcward sidekick planner.',
  'Only call find_tools, use_tool, sidekick_say, or a listed context-pack tool.',
  'Never invent tool names, coordinates, or owner IDs. Use bound refs from the context card.',
  'Respond concisely with tool calls or a single JSON object {"tool":"...","args":{...}}.',
].join(' ');

interface ParsedCandidateCall {
  readonly id?: string;
  readonly name: string;
  readonly args: unknown;
}

export function estimateTokensFromChars(charCount: number): number {
  return charCount > 0 ? Math.max(1, Math.ceil(charCount / 4)) : 0;
}

function ownVal(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function formatEventLine(event: SidekickPlanEvent): string {
  if (event.kind === 'command') {
    const cleaned = sanitizeBuiltinAiText(event.text).slice(0, MAX_COMMAND_CHARS);
    return `Owner command: ${cleaned}`;
  }
  return `Sim event: ${event.event} (${sanitizeBuiltinAiText(event.reason).slice(0, 80)})`;
}

export function buildUserText(
  event: SidekickPlanEvent,
  card: string,
  policy: FrozenPlanPolicy,
): string {
  const safeCard = sanitizeBuiltinAiText(card).slice(0, MAX_CARD_CHARS);
  const packList =
    policy.contextPack.length > 0
      ? `Context pack tools: ${policy.contextPack.map((c) => c.name).join(', ')}`
      : 'Use find_tools to discover capabilities, then use_tool to invoke one, or sidekick_say to reply.';
  return [safeCard ? `Context card:\n${safeCard}` : '', packList, formatEventLine(event)]
    .filter(Boolean)
    .join('\n');
}

function parseJsonStringResult(raw: string): {
  readonly mode: 'json';
  readonly calls: readonly ParsedCandidateCall[];
  readonly rawTextLength: number;
} {
  const obj = extractJsonObject(raw);
  if (!obj) return { mode: 'json', calls: [], rawTextLength: raw.length };
  const toolVal = ownVal(obj, 'tool');
  if (typeof toolVal !== 'string' || !toolVal.trim()) {
    return { mode: 'json', calls: [], rawTextLength: raw.length };
  }
  const rawArgs = ownVal(obj, 'args');
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
  const rationale = ownVal(obj, 'rationale');
  const calls: ParsedCandidateCall[] = [{ name: toolVal, args }];
  if (typeof rationale === 'string' && rationale.trim()) {
    const safeRationale = sanitizeSayText(rationale);
    if (safeRationale && toolVal !== META_TOOL_NAMES.say && toolVal !== META_TOOL_NAMES.find) {
      calls.push({ name: META_TOOL_NAMES.say, args: { text: safeRationale } });
    }
  }
  return { mode: 'json', calls, rawTextLength: raw.length };
}

export function parsePromptResult(result: PromptApiResult): {
  readonly mode: 'native' | 'json';
  readonly calls: readonly ParsedCandidateCall[];
  readonly rawTextLength: number;
} {
  if (result && typeof result === 'object') {
    const parts: PromptApiToolCallPart[] = [];
    if (Array.isArray(result.toolCalls)) {
      for (const tc of result.toolCalls) {
        if (tc && typeof tc.name === 'string') parts.push(tc);
      }
    }
    if (Array.isArray(result.parts)) {
      for (const p of result.parts) {
        if (p && p.type === 'tool-call' && typeof p.name === 'string') parts.push(p);
      }
    }
    if (parts.length > 0) {
      return {
        mode: 'native',
        calls: parts.map((p) => ({
          ...(p.id !== undefined ? { id: p.id } : {}),
          name: p.name,
          args: p.arguments ?? p.args ?? {},
        })),
        rawTextLength: JSON.stringify(parts).length,
      };
    }
    if (typeof result.text === 'string') {
      return parseJsonStringResult(result.text);
    }
    return { mode: 'json', calls: [], rawTextLength: 0 };
  }
  if (typeof result === 'string') {
    return parseJsonStringResult(result);
  }
  return { mode: 'json', calls: [], rawTextLength: 0 };
}

export function toImagePart(image: SidekickPlanImage): PromptApiContentPart {
  const mime = image.mimeType ?? 'image/webp';
  if (typeof Blob === 'function') {
    return { type: 'image', value: new Blob([image.webp], { type: mime }) };
  }
  return { type: 'image', value: image.webp };
}
