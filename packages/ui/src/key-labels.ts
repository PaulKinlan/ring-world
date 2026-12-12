// Device- and layout-localized keyboard labels for UI hints and shortcut badges (#5014).
// Pure, zero-dependency, safe in Node/SSR/headless tests. Uses modern `navigator.userAgentData`
// with `navigator.platform`/`userAgent` fallbacks for Apple keyboards (Option ⌥, Command ⌘,
// Control ⌃) and Chrome's `navigator.keyboard.getLayoutMap()` for non-QWERTY layouts
// (AZERTY, QWERTZ, etc., per `docs/design/26-input-and-devices.md`).

export type KeyboardPlatform = 'mac' | 'other';

export type ModifierKeyName = 'Alt' | 'Meta' | 'Control' | 'Shift';

export type ModifierFormatStyle = 'prose' | 'combo' | 'symbol';

/** Minimal subset of the W3C `KeyboardLayoutMap` interface (`navigator.keyboard.getLayoutMap()`). */
export interface KeyboardLayoutMapLike {
  get(code: string): string | undefined;
}

/** Minimal structural subset of `Navigator` used for platform & layout detection. */
export interface KeyboardNavigatorLike {
  readonly platform?: string;
  readonly userAgent?: string;
  readonly userAgentData?: { readonly platform?: string } | null;
  readonly keyboard?: {
    getLayoutMap?(): Promise<KeyboardLayoutMapLike>;
  } | null;
}

export interface FormatKeyLabelOptions {
  /** Explicit platform override (`'mac'` or `'other'`). Auto-detected from `nav` when omitted. */
  readonly platform?: KeyboardPlatform;
  /** Optional `Navigator` instance used when `platform` is omitted (defaults to `globalThis.navigator`). */
  readonly nav?: KeyboardNavigatorLike | null;
  /** Optional `KeyboardLayoutMap` overriding physical keycaps (`KeyW` -> `Z` on AZERTY). */
  readonly layoutMap?: KeyboardLayoutMapLike | null;
  /** Display style for modifier keys (`'prose'`, `'combo'`, or `'symbol'`). */
  readonly style?: ModifierFormatStyle;
}

const MAC_PLATFORM_RE = /mac|iphone|ipad|ipod|darwin/i;

const CODE_FALLBACK_LABELS: Readonly<Record<string, string>> = {
  Space: 'Space',
  Tab: 'Tab',
  Escape: 'Esc',
  BracketLeft: '[',
  BracketRight: ']',
  Equal: '=',
  Minus: '-',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Home: 'Home',
  End: 'End',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
};

const CHAR_TO_PHYSICAL_CODE: Readonly<Record<string, string>> = {
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '=': 'Equal',
  '-': 'Minus',
  ',': 'Comma',
  '.': 'Period',
  '/': 'Slash',
  '\\': 'Backslash',
  ';': 'Semicolon',
  "'": 'Quote',
  '`': 'Backquote',
};

let cachedLayoutMap: KeyboardLayoutMapLike | null = null;
let layoutLoadPromise: Promise<KeyboardLayoutMapLike | null> | null = null;
const layoutListeners = new Set<(map: KeyboardLayoutMapLike) => void>();

function resolveNavigator(nav?: KeyboardNavigatorLike | null): KeyboardNavigatorLike | null {
  if (nav !== undefined) return nav;
  try {
    return typeof navigator !== 'undefined'
      ? (navigator as unknown as KeyboardNavigatorLike)
      : null;
  } catch {
    return null;
  }
}

/** Detects whether the active device uses an Apple keyboard (`Option ⌥` / `Command ⌘`). */
export function detectKeyboardPlatform(nav?: KeyboardNavigatorLike | null): KeyboardPlatform {
  const target = resolveNavigator(nav);
  if (!target || typeof target !== 'object') return 'other';
  try {
    const chPlatform = target.userAgentData?.platform;
    if (typeof chPlatform === 'string' && chPlatform.length > 0) {
      return MAC_PLATFORM_RE.test(chPlatform) ? 'mac' : 'other';
    }
  } catch {
    // Ignore restricted userAgentData getters.
  }
  try {
    if (typeof target.platform === 'string' && target.platform.length > 0) {
      if (MAC_PLATFORM_RE.test(target.platform)) return 'mac';
    }
  } catch {
    // Ignore restricted platform getters.
  }
  try {
    if (typeof target.userAgent === 'string' && target.userAgent.length > 0) {
      if (MAC_PLATFORM_RE.test(target.userAgent)) return 'mac';
    }
  } catch {
    // Ignore restricted userAgent getters.
  }
  return 'other';
}

function resolvePlatform(opts?: FormatKeyLabelOptions | null): KeyboardPlatform {
  if (opts?.platform === 'mac' || opts?.platform === 'other') return opts.platform;
  return detectKeyboardPlatform(opts?.nav);
}

/** Formats a single modifier key for the current platform (`Option (⌥)` on Mac, `Alt` on PC). */
export function formatModifierKey(
  mod: ModifierKeyName,
  opts?: FormatKeyLabelOptions | null,
): string {
  const platform = resolvePlatform(opts);
  const style: ModifierFormatStyle = opts?.style ?? 'prose';
  if (platform === 'mac') {
    if (mod === 'Alt') {
      if (style === 'symbol') return '⌥';
      return style === 'combo' ? '⌥ Option' : 'Option (⌥)';
    }
    if (mod === 'Meta') {
      if (style === 'symbol') return '⌘';
      return style === 'combo' ? '⌘ Command' : 'Command (⌘)';
    }
    if (mod === 'Control') {
      if (style === 'symbol') return '⌃';
      return style === 'combo' ? '⌃ Control' : 'Control (⌃)';
    }
    if (mod === 'Shift') {
      return style === 'symbol' ? '⇧' : 'Shift';
    }
  }
  if (mod === 'Control') return 'Ctrl';
  if (mod === 'Meta') return 'Super';
  return mod;
}

function formatMappedCharacter(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 3) return null;
  return trimmed.length === 1 ? trimmed.toUpperCase() : trimmed;
}

/**
 * Formats a physical `KeyboardEvent.code` (`KeyW`, `AltLeft`, `BracketLeft`, `Enter`, …)
 * using the active platform and optional `KeyboardLayoutMap` (falling back cleanly to QWERTY).
 */
export function formatPhysicalKey(code: string, opts?: FormatKeyLabelOptions | null): string {
  if (typeof code !== 'string' || code.length === 0) return '';
  const platform = resolvePlatform(opts);
  if (code === 'AltLeft' || code === 'AltRight' || code === 'Alt') {
    return formatModifierKey('Alt', { ...opts, platform });
  }
  if (code === 'MetaLeft' || code === 'MetaRight' || code === 'Meta') {
    return formatModifierKey('Meta', { ...opts, platform });
  }
  if (code === 'ControlLeft' || code === 'ControlRight' || code === 'Control') {
    return formatModifierKey('Control', { ...opts, platform });
  }
  if (code === 'ShiftLeft' || code === 'ShiftRight' || code === 'Shift') {
    return formatModifierKey('Shift', { ...opts, platform });
  }
  if (code === 'Enter') return platform === 'mac' ? 'Return' : 'Enter';
  if (code === 'Backspace') return platform === 'mac' ? 'Delete' : 'Backspace';

  const map = opts?.layoutMap !== undefined ? opts.layoutMap : cachedLayoutMap;
  if (map && typeof map.get === 'function') {
    try {
      const mapped = map.get(code);
      if (mapped !== undefined) {
        const clean = formatMappedCharacter(mapped);
        if (clean) return clean;
      }
    } catch {
      // Ignore layout map lookup errors cleanly.
    }
  }

  if (code.length === 4 && code.startsWith('Key')) {
    return code.slice(3).toUpperCase();
  }
  if (code.length === 6 && code.startsWith('Digit')) {
    return code.slice(5);
  }
  return Object.hasOwn(CODE_FALLBACK_LABELS, code) ? (CODE_FALLBACK_LABELS[code] as string) : code;
}

function tokenToPhysicalCode(token: string): string | null {
  if (token.length === 1) {
    const upper = token.toUpperCase();
    if (upper >= 'A' && upper <= 'Z') return `Key${upper}`;
    if (upper >= '0' && upper <= '9') return `Digit${upper}`;
    if (Object.hasOwn(CHAR_TO_PHYSICAL_CODE, token)) {
      return CHAR_TO_PHYSICAL_CODE[token] as string;
    }
  }
  return null;
}

function formatSingleChord(chord: string, opts: FormatKeyLabelOptions): string {
  const parts = chord.split('+');
  if (parts.length <= 1) {
    const trimmed = chord.trim();
    if (trimmed === 'Alt')
      return formatModifierKey('Alt', { ...opts, style: opts.style ?? 'combo' });
    if (trimmed === 'Ctrl' || trimmed === 'Control') {
      return formatModifierKey('Control', { ...opts, style: opts.style ?? 'combo' });
    }
    if (trimmed === 'Meta' || trimmed === 'Cmd' || trimmed === 'Command') {
      return formatModifierKey('Meta', { ...opts, style: opts.style ?? 'combo' });
    }
    const phys = tokenToPhysicalCode(trimmed);
    if (phys && (opts.layoutMap || cachedLayoutMap)) {
      return formatPhysicalKey(phys, opts);
    }
    return chord;
  }

  const comboStyle: ModifierFormatStyle = opts.style ?? 'combo';
  const mapped = parts.map((rawPart) => {
    const part = rawPart.trim();
    if (part === 'Alt') return formatModifierKey('Alt', { ...opts, style: comboStyle });
    if (part === 'Ctrl' || part === 'Control') {
      return formatModifierKey('Control', { ...opts, style: comboStyle });
    }
    if (part === 'Meta' || part === 'Cmd' || part === 'Command') {
      return formatModifierKey('Meta', { ...opts, style: comboStyle });
    }
    if (part === 'Shift') return formatModifierKey('Shift', { ...opts, style: comboStyle });
    const phys = tokenToPhysicalCode(part);
    if (phys && (opts.layoutMap || cachedLayoutMap)) {
      return formatPhysicalKey(phys, opts);
    }
    return part;
  });
  return mapped.join('+');
}

/**
 * Formats compound shortcut strings (`Alt+Shift+0`, `Shift+Alt+R`, `Alt+Shift+D · Alt+Shift+K`,
 * `1–4 Craft · Alt+Shift+F`) for the active keyboard platform and layout map.
 */
export function formatShortcut(shortcut: string, opts?: FormatKeyLabelOptions | null): string {
  if (typeof shortcut !== 'string' || shortcut.length === 0) return '';
  const resolved: FormatKeyLabelOptions = {
    platform: resolvePlatform(opts),
    layoutMap: opts?.layoutMap !== undefined ? opts.layoutMap : cachedLayoutMap,
    style: opts?.style ?? 'combo',
  };
  if (shortcut.includes(' · ')) {
    return shortcut
      .split(' · ')
      .map((seg) => formatSingleChord(seg, resolved))
      .join(' · ');
  }
  return formatSingleChord(shortcut, resolved);
}

/** Returns the cached Chrome `KeyboardLayoutMap` if already resolved, or `null`. */
export function getCachedKeyboardLayoutMap(): KeyboardLayoutMapLike | null {
  return cachedLayoutMap;
}

/**
 * Resolves and caches Chrome's `navigator.keyboard.getLayoutMap()` safely.
 * Returns `null` on unsupported browsers or restricted contexts (never rejects).
 */
export async function loadKeyboardLayoutMap(
  nav?: KeyboardNavigatorLike | null,
): Promise<KeyboardLayoutMapLike | null> {
  const target = resolveNavigator(nav);
  const useGlobalCache = nav === undefined;
  if (useGlobalCache && cachedLayoutMap) return cachedLayoutMap;
  if (useGlobalCache && layoutLoadPromise) return layoutLoadPromise;
  if (!target?.keyboard || typeof target.keyboard.getLayoutMap !== 'function') {
    return null;
  }
  const run = Promise.resolve()
    .then(() => target.keyboard?.getLayoutMap?.() ?? null)
    .then((map) => {
      const valid = map && typeof map.get === 'function' ? map : null;
      if (useGlobalCache && valid) {
        cachedLayoutMap = valid;
        for (const fn of [...layoutListeners]) {
          try {
            fn(valid);
          } catch {
            // Isolate listener errors cleanly.
          }
        }
        layoutListeners.clear();
      }
      return valid;
    })
    .catch(() => null);
  if (useGlobalCache) {
    layoutLoadPromise = run;
  }
  return run;
}

/**
 * Kicks off lazy Chrome `KeyboardLayoutMap` hydration and invokes `onReady` once resolved
 * (or immediately if already cached). Returns an unsubscribe function.
 */
export function primeKeyboardLayoutMap(
  onReady?: (map: KeyboardLayoutMapLike) => void,
  nav?: KeyboardNavigatorLike | null,
): () => void {
  const useGlobalCache = nav === undefined;
  if (useGlobalCache && cachedLayoutMap) {
    if (onReady) {
      try {
        onReady(cachedLayoutMap);
      } catch {
        // Isolate callback errors cleanly.
      }
    }
    return () => {};
  }
  if (!useGlobalCache) {
    let active = true;
    void loadKeyboardLayoutMap(nav).then((map) => {
      if (active && map && onReady) {
        try {
          onReady(map);
        } catch {
          // Isolate callback errors cleanly.
        }
      }
    });
    return () => {
      active = false;
    };
  }
  if (onReady) layoutListeners.add(onReady);
  void loadKeyboardLayoutMap();
  return () => {
    if (onReady) layoutListeners.delete(onReady);
  };
}

/** Test-only helper resetting the cached global `KeyboardLayoutMap`. */
export function resetKeyboardLayoutMapCacheForTest(): void {
  cachedLayoutMap = null;
  layoutLoadPromise = null;
  layoutListeners.clear();
}
