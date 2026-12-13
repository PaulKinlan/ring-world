// On-device sidekick brain over Chrome's Prompt API (`LanguageModel`), main thread, lazy,
// single reused session (Design 39 §§2, 4, 5, 8, 9; #4877).
// Uses native Prompt API open-loop tool calling when available and falls back cleanly to
// `responseConstraint` JSON output otherwise. Zero cloud fallback.
import { obs as defaultObs } from '@arcward/obs';
import {
  attachDownloadMonitor,
  getLanguageModelAvailability,
  resolveLanguageModelApi,
  sanitizeBuiltinAiText,
} from '../../builtin-ai/capabilities.ts';
import {
  buildJsonFallbackConstraint,
  buildPromptToolDeclarations,
  CapabilityBudgetTracker,
  extractJsonObject,
  type FrozenPlanPolicy,
  freezePlanPolicy,
  META_TOOL_NAMES,
  sanitizeSayText,
  searchPermittedTools,
  validateToolArgs,
} from './policy.ts';
import type {
  BrainObsRecorder,
  BrainToolSet,
  OnDeviceBrainOptions,
  PromptApiContentPart,
  PromptApiCreateOptions,
  PromptApiMessage,
  PromptApiModelLike,
  PromptApiResult,
  PromptApiSessionLike,
  PromptApiToolCallPart,
  SidekickBrain,
  SidekickPlanEvent,
  SidekickPlanImage,
  SidekickPlanOptions,
  ToolCall,
} from './types.ts';

export type {
  BrainCapability,
  BrainCapabilityEffect,
  BrainObsRecorder,
  BrainToolSet,
  OnDeviceBrainOptions,
  PromptApiCreateOptions,
  PromptApiMessage,
  PromptApiModelLike,
  PromptApiResult,
  PromptApiSessionLike,
  SidekickBrain,
  SidekickPlanEvent,
  SidekickPlanImage,
  SidekickPlanOptions,
  ToolCall,
} from './types.ts';

const DEFAULT_MAX_ROUNDS = 4;
const DEFAULT_MAX_TOOL_CALLS = 4;
const MAX_CARD_CHARS = 2_400;
const MAX_COMMAND_CHARS = 500;
const METRIC_PLAN_MS = 'sidekick.plan.ms';
const METRIC_PLAN_TOKENS = 'sidekick.plan.tokens';
const METRIC_TOOL_CALLS = 'sidekick.tool.calls';
const METRIC_TOOL_REJECTED = 'sidekick.tool.rejected';

const DEFAULT_SYSTEM_PROMPT = [
  'You are the Arcward sidekick planner.',
  'Only call find_tools, use_tool, sidekick_say, or a listed context-pack tool.',
  'Never invent tool names, coordinates, or owner IDs. Use bound refs from the context card.',
  'Respond concisely with tool calls or a single JSON object {"tool":"...","args":{...}}.',
].join(' ');

interface ActiveSession {
  readonly session: PromptApiSessionLike;
  readonly signature: string;
  readonly supportsNativeTools: boolean;
  readonly supportsImage: boolean;
}

interface ParsedCandidateCall {
  readonly id?: string;
  readonly name: string;
  readonly args: unknown;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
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

function buildUserText(event: SidekickPlanEvent, card: string, policy: FrozenPlanPolicy): string {
  const safeCard = sanitizeBuiltinAiText(card).slice(0, MAX_CARD_CHARS);
  const packList =
    policy.contextPack.length > 0
      ? `Context pack tools: ${policy.contextPack.map((c) => c.name).join(', ')}`
      : 'Use find_tools to discover capabilities, then use_tool to invoke one, or sidekick_say to reply.';
  return [safeCard ? `Context card:\n${safeCard}` : '', packList, formatEventLine(event)]
    .filter(Boolean)
    .join('\n');
}

function parsePromptResult(result: PromptApiResult): {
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

function toImagePart(image: SidekickPlanImage): PromptApiContentPart {
  const mime = image.mimeType ?? 'image/webp';
  if (typeof Blob === 'function') {
    return { type: 'image', value: new Blob([image.webp], { type: mime }) };
  }
  return { type: 'image', value: image.webp };
}

function destroyQuietly(session: PromptApiSessionLike | null | undefined): void {
  try {
    session?.destroy?.();
  } catch {
    // Ignore teardown failures on torn-down AI sessions.
  }
}

export function createOnDeviceBrain(options: OnDeviceBrainOptions = {}): SidekickBrain {
  const recorder: BrainObsRecorder = options.obs ?? defaultObs;
  const nowMs = options.nowMs ?? (() => performance.now());
  const systemPrompt = options.systemPrompt ?? DEFAULT_SYSTEM_PROMPT;
  const toolCallingMode = options.toolCallingMode ?? 'auto';
  const budgets = new CapabilityBudgetTracker();

  let disposed = false;
  let active: ActiveSession | null = null;
  let pendingCreate: {
    readonly signature: string;
    readonly promise: Promise<ActiveSession | null>;
  } | null = null;

  function resolveApi(): PromptApiModelLike | null {
    return resolveLanguageModelApi(options.env) as PromptApiModelLike | null;
  }

  async function probeImageSupport(api: PromptApiModelLike): Promise<boolean> {
    if (typeof api.availability !== 'function') return true;
    try {
      const avail = await getLanguageModelAvailability(
        { expectedInputs: [{ type: 'text' }, { type: 'image' }] } as PromptApiCreateOptions,
        options.env,
      );
      return avail !== 'unavailable';
    } catch {
      return false;
    }
  }

  async function ensureSession(
    policy: FrozenPlanPolicy,
    wantImage: boolean,
    signal?: AbortSignal,
  ): Promise<ActiveSession | null> {
    if (disposed || signal?.aborted) return null;
    const declarations = buildPromptToolDeclarations(policy);
    const sig = `${declarations.map((d) => d.name).join(',')}|img:${wantImage ? 1 : 0}`;
    if (
      active &&
      (active.signature === sig ||
        (!wantImage &&
          active.signature.startsWith(`${declarations.map((d) => d.name).join(',')}|`)))
    ) {
      return active;
    }
    if (pendingCreate && pendingCreate.signature === sig) {
      return pendingCreate.promise;
    }

    const api = resolveApi();
    if (!api) return null;

    const createPromise = (async (): Promise<ActiveSession | null> => {
      const supportsImage = wantImage ? await probeImageSupport(api) : false;
      if (disposed || signal?.aborted) return null;

      const baseOpts: PromptApiCreateOptions = {
        initialPrompts: [{ role: 'system', content: systemPrompt }],
        systemPrompt,
        ...(signal ? { signal } : {}),
        ...(options.onDownloadProgress
          ? { monitor: attachDownloadMonitor(options.onDownloadProgress) }
          : {}),
        ...(supportsImage
          ? { expectedInputs: [{ type: 'text' }, { type: 'image' }] }
          : { expectedInputs: [{ type: 'text' }] }),
      };

      let session: PromptApiSessionLike | null = null;
      let supportsNativeTools = false;
      let actualImage = supportsImage;

      // Try native Prompt API tool calling first (unless forced to JSON fallback);
      // fall back cleanly to plain/responseConstraint JSON session.
      if (toolCallingMode !== 'json') {
        try {
          session = await api.create({ ...baseOpts, tools: declarations });
          supportsNativeTools = true;
        } catch (err: unknown) {
          if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) throw err;
          if (toolCallingMode === 'native') throw err;
        }
      }
      if (!session) {
        try {
          session = await api.create(baseOpts);
        } catch (imgErr: unknown) {
          if (signal?.aborted || (imgErr instanceof Error && imgErr.name === 'AbortError')) {
            throw imgErr;
          }
          if (!supportsImage) throw imgErr;
          actualImage = false;
          const textOnlyOpts: PromptApiCreateOptions = {
            initialPrompts: [{ role: 'system', content: systemPrompt }],
            systemPrompt,
            ...(signal ? { signal } : {}),
            ...(options.onDownloadProgress
              ? { monitor: attachDownloadMonitor(options.onDownloadProgress) }
              : {}),
          };
          session = await api.create(textOnlyOpts);
        }
      }

      if (disposed || signal?.aborted || !session) {
        destroyQuietly(session);
        return null;
      }
      if (active && active.session !== session) {
        destroyQuietly(active.session);
      }
      const next: ActiveSession = {
        session,
        signature: sig,
        supportsNativeTools,
        supportsImage: actualImage,
      };
      active = next;
      return next;
    })().finally(() => {
      if (pendingCreate?.signature === sig) pendingCreate = null;
    });

    pendingCreate = { signature: sig, promise: createPromise };
    return createPromise;
  }

  return {
    availability() {
      if (disposed) return Promise.resolve('unavailable');
      return getLanguageModelAvailability(undefined, options.env);
    },

    async plan(
      event: SidekickPlanEvent,
      card: string,
      tools: BrainToolSet,
      image?: SidekickPlanImage | null,
      planOpts: SidekickPlanOptions = {},
    ): Promise<ToolCall[]> {
      if (disposed || planOpts.signal?.aborted) return [];

      // 39 §9.1: Freeze allowed tools from owner input BEFORE reading any picture or model output.
      const policy = freezePlanPolicy(event, tools);
      if (!policy) {
        recorder.count(METRIC_TOOL_REJECTED, 1);
        return [];
      }

      // 39 §9.1 / #4871: Never pass an unfiltered picture on a shared world.
      const allowedImage =
        image &&
        image.webp.byteLength > 0 &&
        (!policy.sharedWorld || image.sharedWorldFiltered === true)
          ? image
          : null;

      const avail = await getLanguageModelAvailability(undefined, options.env);
      if (disposed || planOpts.signal?.aborted || avail === 'unavailable') return [];

      const spanTok = recorder.begin('sidekick.plan');
      const startMs = nowMs();
      let acceptedCount = 0;
      let rejectedCount = 0;
      let tokenEstimate = 0;

      try {
        const current = await ensureSession(policy, allowedImage !== null, planOpts.signal);
        if (!current || disposed || planOpts.signal?.aborted) return [];

        const maxRounds = Math.max(
          1,
          Math.min(6, Math.floor(planOpts.maxRounds ?? DEFAULT_MAX_ROUNDS)),
        );
        const maxCalls = Math.max(
          1,
          Math.min(8, Math.floor(planOpts.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS)),
        );
        const constraint = buildJsonFallbackConstraint(policy);
        const userText = buildUserText(event, card, policy);
        tokenEstimate += estimateTokens(userText);

        let nextInput: string | readonly PromptApiMessage[] =
          allowedImage && current.supportsImage
            ? [
                {
                  role: 'user',
                  content: [{ type: 'text', value: userText }, toImagePart(allowedImage)],
                },
              ]
            : userText;

        const accepted: ToolCall[] = [];

        for (let round = 0; round < maxRounds; round += 1) {
          if (disposed || planOpts.signal?.aborted) return [];

          let rawResult: PromptApiResult;
          try {
            rawResult = await current.session.prompt(nextInput, {
              ...(planOpts.signal ? { signal: planOpts.signal } : {}),
              ...(!current.supportsNativeTools ? { responseConstraint: constraint } : {}),
            });
          } catch (err: unknown) {
            if (planOpts.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
              return [];
            }
            // If a multimodal prompt fails on the first round, retry text-only without image.
            if (round === 0 && typeof nextInput !== 'string') {
              rawResult = await current.session.prompt(userText, {
                ...(planOpts.signal ? { signal: planOpts.signal } : {}),
                ...(!current.supportsNativeTools ? { responseConstraint: constraint } : {}),
              });
            } else {
              throw err;
            }
          }

          if (disposed || planOpts.signal?.aborted) return [];

          let parsed = parsePromptResult(rawResult);
          // If WebIDL silently ignored `tools` and the first turn returned unstructured prose,
          // retry once with explicit `responseConstraint` JSON fallback.
          if (
            parsed.calls.length === 0 &&
            current.supportsNativeTools &&
            toolCallingMode === 'auto' &&
            round === 0
          ) {
            const fallbackResult = await current.session.prompt(nextInput, {
              ...(planOpts.signal ? { signal: planOpts.signal } : {}),
              responseConstraint: constraint,
            });
            if (disposed || planOpts.signal?.aborted) return [];
            parsed = parsePromptResult(fallbackResult);
          }
          tokenEstimate += estimateTokens('x'.repeat(parsed.rawTextLength));

          if (parsed.calls.length === 0) {
            if (parsed.rawTextLength > 0) rejectedCount += 1;
            break;
          }

          let followUpNativeParts: PromptApiContentPart[] | null = null;
          let followUpJsonText: string | null = null;

          for (const candidate of parsed.calls) {
            if (accepted.length >= maxCalls) {
              rejectedCount += 1;
              continue;
            }

            if (candidate.name === META_TOOL_NAMES.find) {
              const argsObj =
                candidate.args &&
                typeof candidate.args === 'object' &&
                !Array.isArray(candidate.args)
                  ? (candidate.args as Record<string, unknown>)
                  : {};
              const query = ownVal(argsObj, 'query');
              const limit = ownVal(argsObj, 'limit');
              const hits =
                typeof query === 'string'
                  ? searchPermittedTools(policy, query, typeof limit === 'number' ? limit : 5)
                  : [];
              if (typeof query !== 'string') rejectedCount += 1;
              if (parsed.mode === 'native') {
                followUpNativeParts ??= [];
                followUpNativeParts.push({
                  type: 'tool-response',
                  ...(candidate.id !== undefined ? { id: candidate.id } : {}),
                  name: META_TOOL_NAMES.find,
                  content: hits,
                });
              } else {
                followUpJsonText = `Discovered tools: ${JSON.stringify(hits)}\nRespond with {"tool":"use_tool","args":{"name":"<tool>","args":{...}}} or {"tool":"sidekick_say","args":{"text":"..."}}.`;
              }
              continue;
            }

            if (candidate.name === META_TOOL_NAMES.say) {
              const argsObj =
                candidate.args &&
                typeof candidate.args === 'object' &&
                !Array.isArray(candidate.args)
                  ? (candidate.args as Record<string, unknown>)
                  : {};
              const text = sanitizeSayText(ownVal(argsObj, 'text'));
              if (!text) {
                rejectedCount += 1;
                continue;
              }
              accepted.push({
                tool: META_TOOL_NAMES.say,
                args: { text },
                ownerId: policy.ownerId,
                ...(policy.commandId ? { commandId: policy.commandId } : {}),
                effect: 'reply',
              });
              acceptedCount += 1;
              continue;
            }

            // Unwrap `use_tool(name, args)` or accept a direct context-pack tool call.
            let targetName: string | null = null;
            let targetRawArgs: unknown = null;
            if (candidate.name === META_TOOL_NAMES.use) {
              const argsObj =
                candidate.args &&
                typeof candidate.args === 'object' &&
                !Array.isArray(candidate.args)
                  ? (candidate.args as Record<string, unknown>)
                  : null;
              const innerName = argsObj ? ownVal(argsObj, 'name') : undefined;
              const innerArgs = argsObj ? ownVal(argsObj, 'args') : undefined;
              if (
                typeof innerName !== 'string' ||
                !innerArgs ||
                typeof innerArgs !== 'object' ||
                Array.isArray(innerArgs)
              ) {
                rejectedCount += 1;
                continue;
              }
              targetName = innerName;
              targetRawArgs = innerArgs;
            } else {
              const canonical = policy.aliasToCanonical.get(candidate.name);
              const isPack = canonical
                ? policy.contextPack.some((c) => c.name === canonical)
                : false;
              if (!canonical || !isPack) {
                rejectedCount += 1;
                continue;
              }
              targetName = canonical;
              targetRawArgs = candidate.args;
            }

            const canonical = policy.aliasToCanonical.get(targetName);
            const cap = canonical ? policy.permitted.get(canonical) : undefined;
            if (!cap) {
              rejectedCount += 1;
              continue;
            }

            const checked = validateToolArgs(policy, cap, targetRawArgs);
            if (!checked.ok) {
              rejectedCount += 1;
              continue;
            }

            if (!budgets.consume(cap.name, cap.budget.perMinute, nowMs())) {
              rejectedCount += 1;
              continue;
            }

            accepted.push({
              tool: cap.name,
              args: checked.args,
              ownerId: policy.ownerId,
              ...(policy.commandId ? { commandId: policy.commandId } : {}),
              effect: cap.effect,
            });
            acceptedCount += 1;
          }

          if (accepted.length > 0) break;
          if (followUpNativeParts) {
            nextInput = [{ role: 'tool', content: followUpNativeParts }];
            tokenEstimate += estimateTokens(JSON.stringify(followUpNativeParts));
          } else if (followUpJsonText) {
            nextInput = followUpJsonText;
            tokenEstimate += estimateTokens(followUpJsonText);
          } else {
            break;
          }
        }

        return disposed || planOpts.signal?.aborted ? [] : accepted;
      } catch (err: unknown) {
        options.onError?.(err);
        return [];
      } finally {
        recorder.end(spanTok);
        const elapsed = Math.max(0, nowMs() - startMs);
        recorder.hist(METRIC_PLAN_MS).add(elapsed);
        if (tokenEstimate > 0) recorder.count(METRIC_PLAN_TOKENS, tokenEstimate);
        if (acceptedCount > 0) recorder.count(METRIC_TOOL_CALLS, acceptedCount);
        if (rejectedCount > 0) recorder.count(METRIC_TOOL_REJECTED, rejectedCount);
      }
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      budgets.clear();
      const prev = active;
      active = null;
      pendingCreate = null;
      destroyQuietly(prev?.session);
    },
  };
}
