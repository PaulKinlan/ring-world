/** Reads `?flags=a,b` (including repeated `?flags=a&flags=b`) from a query string. Unknown flags are kept; features check by name. */
export function parseFlags(search: string): ReadonlySet<string> {
  const out = new Set<string>();
  for (const raw of new URLSearchParams(search).getAll('flags')) {
    for (const part of raw.split(',')) {
      const flag = part.trim().toLowerCase();
      if (/^[a-z0-9-]+$/.test(flag)) out.add(flag);
    }
  }
  return out;
}
