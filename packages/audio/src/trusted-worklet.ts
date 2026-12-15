// Trusted Types guard for every AudioWorklet.addModule() sink in `@arcward/audio` (#6608).
// Reuses the shared `'arcward'` TrustedTypePolicy installed by `apps/web/src/skeleton/trusted-types.ts`
// (allowed by `trusted-types arcward default` in `apps/collector/src/headers.ts`) when present, or
// creates a compatible `'arcward'` policy lazily in standalone workbenches / browser tests.
// Falls back cleanly to a passthrough string when `globalThis.trustedTypes` is unavailable
// (Safari, Firefox, Node unit tests) while still rejecting empty / `javascript:` / `data:` URLs.

const ARCWARD_TRUSTED_TYPES_POLICY = 'arcward';
const GLOBAL_POLICY_SYM = Symbol.for('__arcwardTrustedTypesPolicy');
const SENTINEL_ORIGIN = 'https://arcward.invalid';
const ENCODED_TRAVERSAL_RE = /%(?:2e|2f|5c)/i;
const DANGEROUS_SCHEME_RE = /^\s*(?:javascript|data):/i;
const CLOSING_TAG_RE = /<\//;
const MAX_SPECULATION_SCRIPT_CHARS = 16_384;

function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export interface TrustedScriptURLLike {
  toString(): string;
}

interface TrustedScriptLike {
  toString(): string;
}

export interface TrustedTypePolicyLike {
  readonly name: string;
  createScriptURL(input: string): TrustedScriptURLLike;
  createScript?(input: string): TrustedScriptLike;
}

export interface TrustedTypePolicyFactoryLike {
  createPolicy(
    policyName: string,
    policyOptions: {
      createScriptURL?: (input: string) => string;
      createScript?: (input: string) => string;
    },
  ): TrustedTypePolicyLike;
}

export interface TrustedAudioWorkletOptions {
  readonly trustedTypes?: TrustedTypePolicyFactoryLike | null;
  readonly origin?: string | null;
  readonly isDev?: boolean;
}

const policyCache = new WeakMap<TrustedTypePolicyFactoryLike, TrustedTypePolicyLike>();

function defaultIsDev(): boolean {
  try {
    return Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);
  } catch {
    return false;
  }
}

function resolveBaseOrigin(explicitOrigin?: string | null): { origin: string; synthetic: boolean } {
  const candidate =
    explicitOrigin !== undefined
      ? explicitOrigin
      : typeof globalThis.location?.origin === 'string'
        ? globalThis.location.origin
        : null;
  if (typeof candidate === 'string' && candidate.length > 0 && candidate !== 'null') {
    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      throw new TypeError(`Trusted Types: invalid base origin "${candidate}"`);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new TypeError(`Trusted Types: unsupported base protocol "${parsed.protocol}"`);
    }
    return { origin: parsed.origin, synthetic: false };
  }
  return { origin: SENTINEL_ORIGIN, synthetic: true };
}

function validateScriptUrl(
  input: string | URL,
  opts: { readonly origin?: string | null; readonly isDev?: boolean },
  allowServiceWorker: boolean,
): string {
  const raw = input instanceof URL ? input.href : input;
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new TypeError('Trusted Types: AudioWorklet URL must be a non-empty string');
  }
  if (raw !== raw.trim() || hasControlChar(raw) || raw.includes('\\')) {
    throw new TypeError('Trusted Types: AudioWorklet URL contains forbidden characters');
  }

  const { origin: baseOrigin, synthetic } = resolveBaseOrigin(opts.origin);
  if (synthetic && (!raw.startsWith('/') || raw.startsWith('//'))) {
    throw new TypeError(`Trusted Types: rejected absolute/non-root AudioWorklet URL "${raw}"`);
  }

  let parsed: URL;
  try {
    parsed = new URL(raw, baseOrigin);
  } catch {
    throw new TypeError(`Trusted Types: malformed AudioWorklet URL "${raw}"`);
  }

  if (parsed.origin !== baseOrigin) {
    throw new TypeError(`Trusted Types: rejected cross-origin AudioWorklet URL "${parsed.origin}"`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new TypeError(`Trusted Types: rejected protocol "${parsed.protocol}"`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new TypeError('Trusted Types: rejected URL credentials');
  }
  if (parsed.hash !== '' || ENCODED_TRAVERSAL_RE.test(parsed.pathname)) {
    throw new TypeError(`Trusted Types: rejected unsafe path "${parsed.pathname}"`);
  }

  const isDev = opts.isDev ?? defaultIsDev();
  const p = parsed.pathname;
  const isProdAllowed =
    (allowServiceWorker && p === '/sw.js' && parsed.search === '') ||
    (p.startsWith('/assets/') && p.length > '/assets/'.length && (isDev || parsed.search === ''));
  const isDevAllowed =
    isDev &&
    ((p.startsWith('/src/') && p.length > '/src/'.length) ||
      (p.startsWith('/@fs/') && p.length > '/@fs/'.length));

  if (!isProdAllowed && !isDevAllowed) {
    throw new TypeError(`Trusted Types: AudioWorklet URL "${p}" is outside /assets/`);
  }

  return raw;
}

/**
 * Validates that `input` is a same-origin Arcward AudioWorklet script URL under `/assets/`
 * (plus Vite dev `/src/` or `/@fs/` when `isDev` is true). Rejects cross-origin URLs,
 * protocol-relative URLs, `javascript:`, `data:`, `blob:`, `file:`, credentials, hashes, and traversal.
 */
export function validateAudioWorkletUrl(
  input: string | URL,
  opts: { readonly origin?: string | null; readonly isDev?: boolean } = {},
): string {
  return validateScriptUrl(input, opts, false);
}

function validateSpeculationScript(input: string): string {
  if (
    typeof input !== 'string' ||
    input.length === 0 ||
    input.length > MAX_SPECULATION_SCRIPT_CHARS ||
    CLOSING_TAG_RE.test(input)
  ) {
    throw new TypeError('Trusted Types: invalid speculation rules script payload');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    throw new TypeError('Trusted Types: speculation rules script must be valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TypeError('Trusted Types: speculation rules payload must be a JSON object');
  }
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length === 0) {
    throw new TypeError('Trusted Types: speculation rules object cannot be empty');
  }
  for (const [key, val] of entries) {
    if (key !== 'prefetch' && key !== 'prerender') {
      throw new TypeError(`Trusted Types: unexpected speculation rules key "${key}"`);
    }
    if (!Array.isArray(val) || val.some((rule) => !rule || typeof rule !== 'object')) {
      throw new TypeError(`Trusted Types: speculation rules "${key}" must be an array of rules`);
    }
  }
  return input;
}

function getDefaultFactory(): TrustedTypePolicyFactoryLike | null {
  const candidate = (globalThis as { trustedTypes?: unknown }).trustedTypes;
  if (
    candidate &&
    typeof candidate === 'object' &&
    typeof (candidate as TrustedTypePolicyFactoryLike).createPolicy === 'function'
  ) {
    return candidate as TrustedTypePolicyFactoryLike;
  }
  return null;
}

function getAudioTrustedTypesPolicy(
  opts: TrustedAudioWorkletOptions = {},
): TrustedTypePolicyLike | null {
  const factory = opts.trustedTypes !== undefined ? opts.trustedTypes : getDefaultFactory();
  if (!factory) return null;

  const useGlobalSlot =
    opts.trustedTypes === undefined && opts.origin === undefined && opts.isDev === undefined;
  const cached = policyCache.get(factory);
  if (cached) return cached;

  if (useGlobalSlot) {
    const existing = (globalThis as Record<symbol, unknown>)[GLOBAL_POLICY_SYM] as
      | TrustedTypePolicyLike
      | undefined;
    if (existing && typeof existing.createScriptURL === 'function') {
      policyCache.set(factory, existing);
      return existing;
    }
  }

  const policy = factory.createPolicy(ARCWARD_TRUSTED_TYPES_POLICY, {
    createScriptURL: (input) => validateScriptUrl(input, opts, true),
    createScript: (input) => validateSpeculationScript(input),
  });
  policyCache.set(factory, policy);
  if (useGlobalSlot) {
    (globalThis as Record<symbol, unknown>)[GLOBAL_POLICY_SYM] = policy;
  }
  return policy;
}

/**
 * Wraps `url` as a `TrustedScriptURL` via the shared `'arcward'` policy when `trustedTypes` is
 * active; passes the string through when `trustedTypes` is absent (Safari, Firefox, Node tests)
 * while still rejecting empty / `javascript:` / `data:` strings.
 */
export function toTrustedAudioWorkletUrl(
  url: string | URL,
  opts: TrustedAudioWorkletOptions = {},
): TrustedScriptURLLike | string {
  const raw = url instanceof URL ? url.href : url;
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new TypeError('Trusted Types: AudioWorklet URL must be a non-empty string');
  }
  if (DANGEROUS_SCHEME_RE.test(raw)) {
    throw new TypeError(`Trusted Types: rejected dangerous AudioWorklet URL "${raw}"`);
  }
  const policy = getAudioTrustedTypesPolicy(opts);
  if (!policy) return raw;
  const validated = validateAudioWorkletUrl(raw, opts);
  return policy.createScriptURL(validated);
}

/**
 * Registers an AudioWorklet script on `ctx.audioWorklet` after routing `url` through the
 * `'arcward'` Trusted Types policy (no-op passthrough when `trustedTypes` is unavailable).
 */
export function addTrustedAudioWorkletModule(
  ctx: BaseAudioContext,
  url: string | URL,
  opts?: TrustedAudioWorkletOptions,
): Promise<void> {
  try {
    const trusted = toTrustedAudioWorkletUrl(url, opts);
    return Promise.resolve(ctx.audioWorklet.addModule(trusted as unknown as string));
  } catch (err) {
    return Promise.reject(err);
  }
}
