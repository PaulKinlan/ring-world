// What is really switched on, and the shortest link that says so (task flags-on-by-default).
// The Flag Hub used to read only the link's `?flags=`, so every flag that is on by default
// showed as "Off", and switching a default off did nothing: the name left the link and the
// default switched it straight back on. These two pure functions fix both. `effectiveFlags`
// answers "what is on right now" the same way the skeleton does (defaults, then the link,
// then `no-<flag>`), and `linkTokensFor` writes only the differences from the defaults:
// `<flag>` for an extra, `no-<flag>` for a default that was switched off.

/** How the page decides its defaults; injected so tests need no skeleton. */
export interface FlagDefaults {
  /**
   * Every flag that is on by default for a link asking for `requested`, already honouring
   * `no-<flag>` and umbrellas such as `no-render-hifi`.
   */
  resolve(requested: ReadonlySet<string>): readonly string[];
}

const NAME = /^[a-z0-9-]+$/;

/** True for an opt-out token: `no-<flag>` or `-<flag>`. */
export function isOptOutToken(token: string): boolean {
  return token.startsWith('no-') || token.startsWith('-');
}

function isOff(requested: ReadonlySet<string>, flag: string): boolean {
  return requested.has(`no-${flag}`) || requested.has(`-${flag}`);
}

/**
 * The flags that are on: the defaults for this link, what the link asks for, and what the
 * page gave its workers, less anything the link opts out of. Sorted, no opt-out tokens.
 */
export function effectiveFlags(
  requested: ReadonlySet<string>,
  defaults: FlagDefaults,
  workerFlags: readonly string[] = [],
): string[] {
  const on = new Set<string>();
  const add = (raw: unknown): void => {
    if (typeof raw !== 'string' || !NAME.test(raw) || isOptOutToken(raw)) return;
    if (isOff(requested, raw)) return;
    on.add(raw);
  };
  for (const f of defaults.resolve(requested)) add(f);
  for (const f of requested) add(f);
  for (const f of workerFlags) add(f);
  return [...on].sort();
}

/**
 * The `?flags=` tokens that turn the bare-link defaults (`baseline`) into `desired`.
 * Extras are written by name. Defaults missing from `desired` become `no-<flag>` only
 * when `optOutMissing` is true (a single toggle); a preset or reset names what it adds and
 * leaves every default on.
 */
export function linkTokensFor(
  desired: readonly string[],
  baseline: readonly string[],
  optOutMissing: boolean,
): string[] {
  const base = new Set(baseline);
  const want = new Set<string>();
  for (const f of desired) {
    if (typeof f === 'string' && NAME.test(f) && !isOptOutToken(f)) want.add(f);
  }
  const out: string[] = [];
  for (const f of want) if (!base.has(f)) out.push(f);
  if (optOutMissing) {
    for (const f of base) if (!want.has(f)) out.push(`no-${f}`);
  }
  return out.sort();
}
