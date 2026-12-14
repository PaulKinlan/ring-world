// Small SQL text helpers for the admin API (moved out of admin-api.ts, a frozen legacy file).

/** `frame.*` is a prefix; anything else is an exact name (as `pnpm logs --name`). */
export function nameClause(name: string): [string, string] {
  if (name.endsWith('*')) {
    const prefix = name.slice(0, -1).replace(/[\\%_]/g, (c) => `\\${c}`);
    return ["name LIKE ? ESCAPE '\\'", `${prefix}%`];
  }
  return ['name = ?', name];
}

export function likeText(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}
