// On-device Prompt API phrasing for photo field notes (#4917, design 49).
// Uses Chrome's built-in `LanguageModel` ONLY when already `'available'` on the device (Choice FN1:
// never triggers a download), enforces a 6 second limit and fixed JSON response schema, and drops
// any note containing claims unsupported by `supportedByFacts(note, facts)`.
import { type FieldNoteFacts, fieldNoteFactsAreGenerated } from '@arcward/sim';
import type { RingContext } from '@arcward/worldgen';
import type { BuiltinAiEnvironment, LanguageModelCreateOptions } from '../../builtin-ai/types.ts';
import {
  buildFactsBrief,
  FIELD_NOTE_RESPONSE_SCHEMA,
  FIELD_NOTE_SYSTEM_PROMPT,
  parseModelNoteResponse,
} from './prompt.ts';
import { supportedByFacts } from './verify.ts';

export const MODEL_NOTE_TIMEOUT_MS = 6_000;

export type ModelNoteImageInput = CanvasImageSource | Blob | ImageData | null | undefined;

interface MultimodalContentPart {
  readonly type: 'text' | 'image';
  readonly value: string | NonNullable<ModelNoteImageInput>;
}

interface MultimodalPromptMessage {
  readonly role: 'user' | 'system' | 'assistant';
  readonly content: string | readonly MultimodalContentPart[];
}

interface ModelSessionLike {
  prompt(
    input: string | readonly MultimodalPromptMessage[],
    options?: { readonly signal?: AbortSignal; readonly responseConstraint?: unknown },
  ): Promise<string>;
  destroy?(): void;
}

export interface ModelNoteOptions {
  readonly env?: BuiltinAiEnvironment | null;
  readonly ctx?: RingContext;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly loadBuiltinAi?: () => Promise<{
    getLanguageModelAvailability: typeof import('../../builtin-ai/index.ts')['getLanguageModelAvailability'];
    resolveLanguageModelApi: typeof import('../../builtin-ai/index.ts')['resolveLanguageModelApi'];
  }>;
}

function hasHostApi(env?: BuiltinAiEnvironment | null): boolean {
  const host =
    env && typeof env === 'object'
      ? env
      : typeof globalThis === 'object' && globalThis !== null
        ? (globalThis as unknown as BuiltinAiEnvironment)
        : null;
  if (!host) return false;
  return Boolean(host.LanguageModel ?? host.ai?.languageModel);
}

function isPlainFacts(facts: FieldNoteFacts): boolean {
  if (!facts || typeof facts !== 'object' || Array.isArray(facts) || facts.v !== 1) return false;
  const proto = Object.getPrototypeOf(facts);
  return proto === Object.prototype || proto === null;
}

function buildCreateOptions(hasImage: boolean): LanguageModelCreateOptions & {
  readonly expectedInputs: readonly { readonly type: 'text' | 'image' }[];
} {
  const expectedInputs = hasImage
    ? ([{ type: 'text' }, { type: 'image' }] as const)
    : ([{ type: 'text' }] as const);
  return {
    initialPrompts: [{ role: 'system', content: FIELD_NOTE_SYSTEM_PROMPT }],
    systemPrompt: FIELD_NOTE_SYSTEM_PROMPT,
    expectedInputs,
  };
}

/** Checks without triggering a download whether an on-device `LanguageModel` is `'available'`. */
export async function hasAvailableLanguageModel(
  hasImage: boolean,
  opts: Pick<ModelNoteOptions, 'env' | 'loadBuiltinAi' | 'signal'> = {},
): Promise<boolean> {
  if (opts.signal?.aborted || !hasHostApi(opts.env)) return false;
  const { getLanguageModelAvailability } = await (opts.loadBuiltinAi
    ? opts.loadBuiltinAi()
    : import('../../builtin-ai/index.ts'));
  const avail = await getLanguageModelAvailability(buildCreateOptions(hasImage), opts.env);
  return avail === 'available' && !opts.signal?.aborted;
}

/**
 * Asks an already-downloaded Chrome built-in `LanguageModel` to phrase a note from `facts` and
 * `image`, verifying every claim against `facts`. Returns `undefined` when unavailable, aborted,
 * timed out, invalid, or unsupported (so the caller falls back cleanly to `templateNote`).
 */
export async function modelNote(
  facts: FieldNoteFacts,
  image?: ModelNoteImageInput,
  opts: ModelNoteOptions = {},
): Promise<string | undefined> {
  if (!isPlainFacts(facts)) return undefined;
  if (opts.ctx && !fieldNoteFactsAreGenerated(opts.ctx, facts)) return undefined;
  if (opts.signal?.aborted) return undefined;
  if (!hasHostApi(opts.env)) return undefined;

  const { getLanguageModelAvailability, resolveLanguageModelApi } = await (opts.loadBuiltinAi
    ? opts.loadBuiltinAi()
    : import('../../builtin-ai/index.ts'));

  const api = resolveLanguageModelApi(opts.env);
  if (!api) return undefined;

  const hasImage = image !== null && image !== undefined;
  const createOpts = buildCreateOptions(hasImage);

  // Choice FN1: only proceed when the model is already available (`available` / `readily`); never trigger a download.
  const availability = await getLanguageModelAvailability(createOpts, opts.env);
  if (availability !== 'available') return undefined;
  if (opts.signal?.aborted) return undefined;

  const timeoutMs =
    typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? opts.timeoutMs
      : MODEL_NOTE_TIMEOUT_MS;

  const ac = new AbortController();
  let timedOut = false;
  const onParentAbort = (): void => ac.abort();
  opts.signal?.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort();
  }, timeoutMs);
  (timer as unknown as { unref?: () => void }).unref?.();

  let session: ModelSessionLike | null = null;
  try {
    const abortPromise = new Promise<never>((_resolve, reject) => {
      if (ac.signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      ac.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
        once: true,
      });
    });

    session = (await Promise.race([
      api.create({ ...createOpts, signal: ac.signal }),
      abortPromise,
    ])) as unknown as ModelSessionLike;

    if (!session || typeof session.prompt !== 'function' || ac.signal.aborted) {
      return undefined;
    }

    const brief = buildFactsBrief(facts);
    const input: string | readonly MultimodalPromptMessage[] = hasImage
      ? [
          {
            role: 'user',
            content: [
              { type: 'text', value: brief },
              { type: 'image', value: image },
            ],
          },
        ]
      : brief;

    const raw = await Promise.race([
      session.prompt(input, {
        signal: ac.signal,
        responseConstraint: FIELD_NOTE_RESPONSE_SCHEMA,
      }),
      abortPromise,
    ]);

    if (ac.signal.aborted || timedOut) return undefined;
    const candidate = parseModelNoteResponse(raw);
    if (!candidate) return undefined;
    return supportedByFacts(candidate, facts) ? candidate : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onParentAbort);
    try {
      session?.destroy?.();
    } catch {
      // Ignore cleanup errors on aborted or torn-down sessions.
    }
  }
}
