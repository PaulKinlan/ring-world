/** Reads `?flags=a,b` from a query string. Unknown flags are kept; features check by name. */
export function parseFlags(search: string): ReadonlySet<string> {
  const raw = new URLSearchParams(search).get('flags') ?? '';
  return new Set(
    raw
      .split(',')
      .map((f) => f.trim().toLowerCase())
      .filter((f) => /^[a-z0-9-]+$/.test(f)),
  );
}
