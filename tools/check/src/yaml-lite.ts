// Zero-dependency strict YAML subset parser for docs/{tasks,decisions} frontmatter
// and pnpm-lock.yaml v9 sections (`#5693`, Design 73 §4.1); null-prototype maps prevent pollution.
interface LockfileSnapshotEntry {
  optionalDependencies?: Record<string, string>;
}
interface LockfileSections {
  readonly packages: Record<string, true>;
  readonly snapshots: Record<string, LockfileSnapshotEntry>;
}
const ESCAPES: Record<string, string> = {
  n: '\n',
  r: '\r',
  t: '\t',
  '"': '"',
  '\\': '\\',
  '/': '/',
  '0': '\0',
};
const nullMap = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;

/** Advances past a quoted literal starting at `start`, returning index of closing quote or -1. */
function scanQuoted(s: string, start: number): number {
  const q = s[start];
  for (let i = start + 1; i < s.length; i++) {
    const ch = s[i];
    if (q === "'") {
      if (ch === "'") {
        if (s[i + 1] === "'") i++;
        else return i;
      }
    } else if (ch === '\\') {
      i++;
    } else if (ch === '"') {
      return i;
    }
  }
  return -1;
}

/** Strips `# ...` comments outside quotes (YAML 1.2: `#` at start or preceded by space/tab). */
function stripComment(line: string): string {
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" || ch === '"') {
      const end = scanQuoted(line, i);
      if (end < 0) return line.trimEnd();
      i = end;
    } else if (ch === '#' && (i === 0 || line[i - 1] === ' ' || line[i - 1] === '\t')) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line.trimEnd();
}

/** Finds first YAML mapping `:` outside quotes/flow collections followed by EOL or whitespace. */
function findMappingColon(text: string): number {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'" || ch === '"') {
      const end = scanQuoted(text, i);
      if (end < 0) throw new Error('unclosed quote in YAML line');
      i = end;
    } else if (ch === '[' || ch === '{') {
      depth++;
    } else if (ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
    } else if (ch === ':' && depth === 0) {
      const next = text[i + 1];
      if (next === undefined || next === ' ' || next === '\t') return i;
    }
  }
  return -1;
}

function parseQuotedString(raw: string): string {
  const q = raw[0];
  if (q === "'") {
    let out = '';
    for (let i = 1; i < raw.length; i++) {
      if (raw[i] === "'") {
        if (raw[i + 1] === "'") {
          out += "'";
          i++;
        } else {
          if (i !== raw.length - 1) throw new Error(`unexpected trailing characters: ${raw}`);
          return out;
        }
      } else out += raw[i];
    }
    throw new Error(`unclosed single-quoted string: ${raw}`);
  }
  let out = '';
  for (let i = 1; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\') {
      const esc = raw[++i];
      if (esc === undefined) throw new Error(`unterminated escape: ${raw}`);
      if (esc === 'u') {
        const hex = raw.slice(i + 1, i + 5);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Error(`invalid unicode escape '\\u${hex}'`);
        out += String.fromCharCode(Number.parseInt(hex, 16));
        i += 4;
      } else if (Object.hasOwn(ESCAPES, esc)) {
        out += ESCAPES[esc];
      } else {
        throw new Error(`unsupported escape '\\${esc}'`);
      }
    } else if (ch === '"') {
      if (i !== raw.length - 1) throw new Error(`unexpected trailing characters: ${raw}`);
      return out;
    } else out += ch;
  }
  throw new Error(`unclosed double-quoted string: ${raw}`);
}

function unquoteKey(raw: string): string {
  const s = raw.trim();
  if (!s) throw new Error('empty mapping key');
  return s[0] === "'" || s[0] === '"' ? parseQuotedString(s) : s;
}

function splitFlowItems(inner: string): string[] {
  const items: string[] = [];
  let start = 0;
  let sq = 0;
  let br = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "'" || ch === '"') {
      const end = scanQuoted(inner, i);
      if (end < 0) throw new Error('unclosed quote inside flow collection');
      i = end;
    } else if (ch === '[') sq++;
    else if (ch === ']') {
      if (--sq < 0) throw new Error('unbalanced ] in flow collection');
    } else if (ch === '{') br++;
    else if (ch === '}') {
      if (--br < 0) throw new Error('unbalanced } in flow collection');
    } else if (ch === ',' && sq === 0 && br === 0) {
      items.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  if (sq !== 0 || br !== 0) throw new Error('unclosed bracket/brace inside flow collection');
  items.push(inner.slice(start));
  return items;
}

function splitFlowEntries(raw: string, open: '[' | '{', close: ']' | '}'): string[] {
  if (!raw.startsWith(open) || !raw.endsWith(close))
    throw new Error(`unclosed flow ${open}: ${raw}`);
  const inner = raw.slice(1, -1).trim();
  if (!inner) return [];
  const rawParts = splitFlowItems(inner);
  const out: string[] = [];
  for (let i = 0; i < rawParts.length; i++) {
    const item = (rawParts[i] ?? '').trim();
    if (!item) {
      if (i === rawParts.length - 1) continue;
      throw new Error(`empty element in flow ${open}: ${raw}`);
    }
    out.push(item);
  }
  return out;
}

function parseFlowObject(raw: string): Record<string, unknown> {
  const out = nullMap<unknown>();
  for (const entry of splitFlowEntries(raw, '{', '}')) {
    const [k, val] = splitEntry(entry, `missing ':' in flow object entry: ${entry}`);
    out[k] = val === '' ? null : parseScalar(val);
  }
  return out;
}

function parseScalar(raw: string): unknown {
  const s = raw.trim();
  if (!s) return null;
  if (s[0] === "'" || s[0] === '"') return parseQuotedString(s);
  if (s[0] === '[') return splitFlowEntries(s, '[', ']').map(parseScalar);
  if (s[0] === '{') return parseFlowObject(s);
  if (s[0] === ']' || s[0] === '}') throw new Error(`unexpected flow token: ${s}`);
  if (findMappingColon(s) >= 0) throw new Error(`unquoted ':' in scalar value: ${s}`);
  if (s === 'null' || s === '~') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return n;
  }
  return s;
}

function countIndent(line: string, lineNum: number): number {
  let i = 0;
  while (i < line.length) {
    if (line[i] === ' ') i++;
    else if (line[i] === '\t') throw new Error(`line ${lineNum}: tabs are not allowed in YAML`);
    else break;
  }
  return i;
}

/**
 * Strict YAML frontmatter parser supporting mappings, block sequences, flow arrays/objects,
 * quoted strings with escapes, `#` comments, booleans, numbers, null, and LF/CRLF.
 */
export function parseFrontmatter(src: string): unknown {
  const lines = src.split(/\r?\n/);
  const out = nullMap<unknown>();
  let hasEntries = false;
  let seqKey: string | null = null;
  let seqIndent: number | null = null;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i] ?? '';
    const indent = countIndent(rawLine, i + 1);
    const content = stripComment(rawLine.slice(indent));
    if (!content || (indent === 0 && (content === '---' || content === '...'))) continue;

    if (indent === 0 && content !== '-' && !content.startsWith('- ')) {
      const colon = findMappingColon(content);
      if (colon < 0) {
        if (!hasEntries) {
          for (let j = i + 1; j < lines.length; j++) {
            const rl = lines[j] ?? '';
            if (stripComment(rl.slice(countIndent(rl, j + 1)))) {
              throw new Error(`line ${i + 1}: expected 'key: value' mapping entry`);
            }
          }
          return parseScalar(content);
        }
        throw new Error(`line ${i + 1}: expected 'key: value' mapping entry`);
      }
      const key = unquoteKey(content.slice(0, colon));
      if (Object.hasOwn(out, key)) throw new Error(`line ${i + 1}: duplicate key '${key}'`);
      const rest = content.slice(colon + 1).trim();
      hasEntries = true;
      out[key] = rest === '' ? null : parseScalar(rest);
      seqKey = rest === '' ? key : null;
      seqIndent = null;
    } else {
      if (seqKey === null) {
        throw new Error(
          `line ${i + 1}: ${indent === 0 ? 'unexpected sequence item at root' : 'unexpected indentation'}`,
        );
      }
      if (content !== '-' && !content.startsWith('- ')) {
        throw new Error(`line ${i + 1}: expected sequence item '- ...' under '${seqKey}'`);
      }
      if (seqIndent === null) {
        seqIndent = indent;
        out[seqKey] = [];
      } else if (indent !== seqIndent) {
        throw new Error(`line ${i + 1}: inconsistent sequence indentation`);
      }
      (out[seqKey] as unknown[]).push(parseScalar(content.slice(1).trim()));
    }
  }

  return hasEntries ? out : null;
}

function toStringMap(obj: Record<string, unknown>): Record<string, string> {
  const out = nullMap<string>();
  for (const [k, v] of Object.entries(obj)) out[k] = String(v ?? '');
  return out;
}

function splitEntry(content: string, errMsg: string): [string, string] {
  const colon = findMappingColon(content);
  if (colon < 0) throw new Error(errMsg);
  return [unquoteKey(content.slice(0, colon)), content.slice(colon + 1).trim()];
}

/**
 * Single-pass linear scanner extracting `packages:` keys, `snapshots:` keys, and each snapshot's
 * `optionalDependencies:` map from a `pnpm-lock.yaml` document (zero external dependencies).
 */
export function parseLockfileSections(src: string): LockfileSections {
  const lines = src.split(/\r?\n/);
  const packages = nullMap<true>();
  const snapshots = nullMap<LockfileSnapshotEntry>();
  let hasTop = false;
  let section: 'packages' | 'snapshots' | 'other' | null = null;
  let snap: LockfileSnapshotEntry | null = null;
  let inOptDeps = false;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i] ?? '';
    const indent = countIndent(rawLine, i + 1);
    const content = stripComment(rawLine.slice(indent));
    if (!content || (indent === 0 && (content === '---' || content === '...'))) continue;

    if (indent === 0) {
      const [key] = splitEntry(content, `line ${i + 1}: top-level YAML document must be a mapping`);
      hasTop = true;
      section = key === 'packages' || key === 'snapshots' ? key : 'other';
      snap = null;
      inOptDeps = false;
      continue;
    }
    if (!hasTop) throw new Error(`line ${i + 1}: unexpected indentation before top-level mapping`);

    if (section === 'packages' && indent === 2) {
      const [key] = splitEntry(content, `line ${i + 1}: expected package mapping key`);
      packages[key] = true;
    } else if (section === 'snapshots') {
      if (indent === 2) {
        const [key, rest] = splitEntry(content, `line ${i + 1}: expected snapshot mapping key`);
        const entry = nullMap<Record<string, string>>() as unknown as LockfileSnapshotEntry;
        if (rest.startsWith('{')) {
          const obj = parseFlowObject(rest);
          const rawOpt = Object.hasOwn(obj, 'optionalDependencies')
            ? obj.optionalDependencies
            : undefined;
          if (typeof rawOpt === 'object' && rawOpt !== null && !Array.isArray(rawOpt)) {
            entry.optionalDependencies = toStringMap(rawOpt as Record<string, unknown>);
          }
        }
        snapshots[key] = entry;
        snap = entry;
        inOptDeps = false;
      } else if (indent === 4 && snap !== null) {
        const colon = findMappingColon(content);
        if (colon < 0) continue;
        if (unquoteKey(content.slice(0, colon)) === 'optionalDependencies') {
          inOptDeps = true;
          const rest = content.slice(colon + 1).trim();
          snap.optionalDependencies = rest.startsWith('{')
            ? toStringMap(parseFlowObject(rest))
            : nullMap<string>();
        } else {
          inOptDeps = false;
        }
      } else if (indent === 6 && inOptDeps && snap?.optionalDependencies) {
        const [k, rawVal] = splitEntry(content, `line ${i + 1}: expected optionalDependency entry`);
        snap.optionalDependencies[k] =
          rawVal && (rawVal[0] === "'" || rawVal[0] === '"') ? parseQuotedString(rawVal) : rawVal;
      }
    }
  }

  if (!hasTop) throw new Error('top-level YAML document must be a mapping');
  return { packages, snapshots };
}
