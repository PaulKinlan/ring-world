// Imports must go through another package's entry and be declared as a dependency,
// and relative imports must not leave the package.
import { join, relative, resolve, sep } from 'node:path';
import { regexMayStart, trailingCodeTail } from './determinism.ts';
import { readSnapshotText } from './snapshot.ts';
import { listTs, type Pkg } from './workspace.ts';

const IMPORT_RE =
  /^[ \t]*(?:import|export)\b[^;'"=():]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|^[ \t]*import[ \t]*['"]([^'"]+)['"]/gm;

function isSpaceCode(code: number): boolean {
  return (
    code === 0x20 ||
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0d ||
    code === 0x0c ||
    code === 0x0b ||
    code === 0xa0
  );
}

function isWordOrDotCode(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x5f ||
    code === 0x24 ||
    code === 0x2e
  );
}

/** O(1) backward check equivalent to `/(?:^|[^\w$.])(?:from|import\s*\(?)\s*$/.test(out)`. */
function isImportSpecifierContext(out: string): boolean {
  let i = out.length - 1;
  while (i >= 0 && isSpaceCode(out.charCodeAt(i))) i--;
  if (i < 0) return false;
  if (out.charCodeAt(i) === 0x28) {
    // Dynamic `import(`
    i--;
    while (i >= 0 && isSpaceCode(out.charCodeAt(i))) i--;
    if (i < 5) return false;
    if (out.slice(i - 5, i + 1) !== 'import') return false;
    return i === 5 || !isWordOrDotCode(out.charCodeAt(i - 6));
  }
  if (i >= 3 && out.slice(i - 3, i + 1) === 'from') {
    return i === 3 || !isWordOrDotCode(out.charCodeAt(i - 4));
  }
  if (i >= 5 && out.slice(i - 5, i + 1) === 'import') {
    return i === 5 || !isWordOrDotCode(out.charCodeAt(i - 6));
  }
  return false;
}

function blankSlice(src: string, start: number, end: number): string {
  if (end <= start) return '';
  const firstNl = src.indexOf('\n', start);
  if (firstNl === -1 || firstNl >= end) return ' '.repeat(end - start);
  let out = '';
  let cursor = start;
  let nl = firstNl;
  while (nl !== -1 && nl < end) {
    if (nl > cursor) out += ' '.repeat(nl - cursor);
    out += '\n';
    cursor = nl + 1;
    nl = src.indexOf('\n', cursor);
  }
  if (cursor < end) out += ' '.repeat(end - cursor);
  return out;
}

/**
 * Strips comments, regex literals, template literal text, and non-import string literals
 * (keeping string literals immediately after `from`, `import`, or `import(`) so import
 * scanning never trips on quotes inside comments or example imports inside comments/strings.
 */
export function stripNonImportCode(src: string): string {
  const parts: string[] = [];
  let i = 0;
  const n = src.length;
  const templates: number[] = [];
  let inTemplate = false;
  while (i < n) {
    if (inTemplate) {
      const start = i;
      while (i < n) {
        const ch = src.charCodeAt(i);
        if (ch === 0x5c) {
          i += i + 1 < n ? 2 : 1;
        } else if (ch === 0x60) {
          parts.push(blankSlice(src, start, i), '_');
          inTemplate = false;
          i++;
          break;
        } else if (ch === 0x24 && src.charCodeAt(i + 1) === 0x7b) {
          parts.push(blankSlice(src, start, i), '  ');
          inTemplate = false;
          templates.push(0);
          i += 2;
          break;
        } else {
          i++;
        }
      }
      if (inTemplate) parts.push(blankSlice(src, start, i));
      continue;
    }
    const ch = src.charCodeAt(i);
    if (ch === 0x2f) {
      const d = src.charCodeAt(i + 1);
      if (d === 0x2f) {
        const nl = src.indexOf('\n', i + 2);
        const stop = nl === -1 ? n : nl;
        parts.push(' '.repeat(stop - i));
        i = stop;
      } else if (d === 0x2a) {
        const end = src.indexOf('*/', i + 2);
        const stop = end === -1 ? n : end + 2;
        parts.push(blankSlice(src, i, stop));
        i = stop;
      } else if (regexMayStart(trailingCodeTail(parts))) {
        const start = i;
        i++;
        let inClass = false;
        while (i < n && src.charCodeAt(i) !== 0x0a && (inClass || src.charCodeAt(i) !== 0x2f)) {
          const rc = src.charCodeAt(i);
          if (rc === 0x5c && i + 1 < n && src.charCodeAt(i + 1) !== 0x0a) {
            i += 2;
            continue;
          }
          if (rc === 0x5b) inClass = true;
          else if (rc === 0x5d) inClass = false;
          i++;
        }
        parts.push(blankSlice(src, start, i));
        if (i < n && src.charCodeAt(i) === 0x2f) {
          parts.push('_');
          i++;
        }
      } else {
        parts.push('/');
        i++;
      }
    } else if (ch === 0x27 || ch === 0x22) {
      const keepSpecifier = isImportSpecifierContext(trailingCodeTail(parts));
      const start = i;
      i++;
      while (i < n) {
        const sc = src.charCodeAt(i);
        if (sc === ch || sc === 0x0a) break;
        if (sc === 0x5c && i + 1 < n) {
          i += 2;
          continue;
        }
        i++;
      }
      const closed = i < n && src.charCodeAt(i) === ch;
      if (closed) i++;
      if (keepSpecifier) {
        parts.push(src.slice(start, i));
      } else {
        const blankEnd = closed ? i - 1 : i;
        parts.push(blankSlice(src, start, blankEnd));
        if (closed) parts.push('_');
      }
    } else if (ch === 0x60) {
      inTemplate = true;
      parts.push(' ');
      i++;
    } else if (templates.length > 0 && (ch === 0x7b || ch === 0x7d)) {
      const top = templates.length - 1;
      if (ch === 0x7b) {
        templates[top] = (templates[top] as number) + 1;
        parts.push('{');
        i++;
      } else if (templates[top] === 0) {
        templates.pop();
        inTemplate = true;
        parts.push(' ');
        i++;
      } else {
        templates[top] = (templates[top] as number) - 1;
        parts.push('}');
        i++;
      }
    } else {
      const runStart = i;
      i++;
      if (templates.length > 0) {
        while (i < n) {
          const c = src.charCodeAt(i);
          if (c === 0x2f || c === 0x27 || c === 0x22 || c === 0x60 || c === 0x7b || c === 0x7d) {
            break;
          }
          i++;
        }
      } else {
        while (i < n) {
          const c = src.charCodeAt(i);
          if (c === 0x2f || c === 0x27 || c === 0x22 || c === 0x60) break;
          i++;
        }
      }
      parts.push(src.slice(runStart, i));
    }
  }
  return parts.join('');
}

export function checkImports(root: string, pkgs: Pkg[]): string[] {
  const errors: string[] = [];
  for (const p of pkgs) {
    const pkgRoot = resolve(root, p.dir);
    for (const file of listTs(pkgRoot)) {
      const raw = readSnapshotText(file);
      if (!raw.includes('import') && !raw.includes('from')) continue;
      const src = stripNonImportCode(raw);
      const rel = relative(root, file);
      for (const m of src.matchAll(IMPORT_RE)) {
        const spec = m[1] ?? m[2] ?? m[3];
        if (!spec) continue;
        if (spec.startsWith('@arcward/')) {
          const parts = spec.split('/');
          const name = parts.slice(0, 2).join('/');
          if (parts.length > 2)
            errors.push(`${rel}: deep import '${spec}'; import '${name}' instead`);
          if (name !== p.name && !p.deps.includes(name)) {
            errors.push(`${rel}: imports ${name} but ${p.name} does not list it in package.json`);
          }
        } else if (spec.startsWith('.')) {
          const target = resolve(join(file, '..'), spec);
          if (target !== pkgRoot && !target.startsWith(pkgRoot + sep)) {
            errors.push(
              `${rel}: relative import '${spec}' leaves the package; use the other package's entry`,
            );
          }
        }
      }
    }
  }
  return errors;
}
