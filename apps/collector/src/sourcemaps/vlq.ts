// Zero-dependency Base64 VLQ decoder for Source Map v3 (ECMA-426).
const CHAR_TO_INT = new Int8Array(128).fill(-1);
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
for (let i = 0; i < ALPHABET.length; i++) {
  CHAR_TO_INT[ALPHABET.charCodeAt(i)] = i;
}

/** One decoded segment on a generated line (all indices 0-based; -1 means absent). */
export interface MappingSegment {
  readonly genCol: number;
  readonly source: number;
  readonly origLine: number;
  readonly origCol: number;
  readonly name: number;
}

/**
 * Decodes a single Base64 VLQ signed integer starting at `index`.
 * Returns `null` on invalid characters or truncated continuation sequences.
 */
export function decodeVlqValue(
  input: string,
  index: number,
): { value: number; next: number } | null {
  if (typeof input !== 'string' || !Number.isInteger(index) || index < 0 || index >= input.length) {
    return null;
  }
  let result = 0;
  let shift = 0;
  let i = index;
  while (i < input.length) {
    const code = input.charCodeAt(i++);
    const digit = code < 128 ? (CHAR_TO_INT[code] ?? -1) : -1;
    if (digit < 0) return null;
    const cont = (digit & 32) !== 0;
    result += (digit & 31) * 2 ** shift;
    shift += 5;
    if (!cont) {
      const neg = (result & 1) === 1;
      const mag = Math.floor(result / 2);
      return { value: neg ? -mag : mag, next: i };
    }
    if (shift > 30) return null;
  }
  return null;
}

/**
 * Decodes a Source Map v3 `mappings` string into per-line arrays of segments sorted
 * by generated column. Malformed segments are skipped rather than throwing.
 */
export function decodeMappings(mappings: string): MappingSegment[][] {
  if (typeof mappings !== 'string') return [[]];
  const lines: MappingSegment[][] = [];
  let line: MappingSegment[] = [];
  let genCol = 0;
  let source = 0;
  let origLine = 0;
  let origCol = 0;
  let name = 0;
  let i = 0;
  const len = mappings.length;

  while (i < len) {
    const ch = mappings.charCodeAt(i);
    if (ch === 59 /* ; */) {
      lines.push(finishLine(line));
      line = [];
      genCol = 0;
      i++;
      continue;
    }
    if (ch === 44 /* , */) {
      i++;
      continue;
    }

    const fields: number[] = [];
    let ok = true;
    while (i < len) {
      const c = mappings.charCodeAt(i);
      if (c === 44 /* , */ || c === 59 /* ; */) break;
      const decoded = decodeVlqValue(mappings, i);
      if (!decoded) {
        ok = false;
        break;
      }
      fields.push(decoded.value);
      i = decoded.next;
    }

    if (!ok) {
      // Advance to the next separator so one corrupt segment never stalls decoding.
      while (i < len && mappings.charCodeAt(i) !== 44 && mappings.charCodeAt(i) !== 59) i++;
      continue;
    }

    if (fields.length === 1) {
      genCol += fields[0] as number;
      line.push({ genCol, source: -1, origLine: -1, origCol: -1, name: -1 });
    } else if (fields.length >= 4) {
      genCol += fields[0] as number;
      source += fields[1] as number;
      origLine += fields[2] as number;
      origCol += fields[3] as number;
      let segName = -1;
      if (fields.length >= 5) {
        name += fields[4] as number;
        segName = name;
      }
      line.push({ genCol, source, origLine, origCol, name: segName });
    }
  }

  lines.push(finishLine(line));
  return lines;
}

function finishLine(line: MappingSegment[]): MappingSegment[] {
  for (let k = 1; k < line.length; k++) {
    if ((line[k]?.genCol ?? 0) < (line[k - 1]?.genCol ?? 0)) {
      line.sort((a, b) => a.genCol - b.genCol);
      break;
    }
  }
  return line;
}
