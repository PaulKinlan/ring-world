// Imports must go through another package's entry and be declared as a dependency,
// and relative imports must not leave the package.
import { readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { regexMayStart } from './determinism.ts';
import { listTs, type Pkg } from './workspace.ts';

const IMPORT_RE =
  /^\s*(?:import|export)\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s*['"]([^'"]+)['"]/gm;

/**
 * Strips comments, regex literals, template literal text, and non-import string literals
 * (keeping string literals immediately after `from`, `import`, or `import(`) so import
 * scanning never trips on quotes inside comments or example imports inside comments/strings.
 */
export function stripNonImportCode(src: string): string {
  let out = '';
  let i = 0;
  const n = src.length;
  const blank = (c: string): string => (c === '\n' ? '\n' : ' ');
  const templates: number[] = [];
  let inTemplate = false;
  while (i < n) {
    const c = src[i] as string;
    const d = src[i + 1];
    if (inTemplate) {
      if (c === '\\') {
        if (i + 1 < n) {
          out += ` ${blank(d as string)}`;
          i += 2;
        } else {
          out += ' ';
          i++;
        }
      } else if (c === '`') {
        inTemplate = false;
        out += '_';
        i++;
      } else if (c === '$' && d === '{') {
        inTemplate = false;
        templates.push(0);
        out += '  ';
        i += 2;
      } else {
        out += blank(c);
        i++;
      }
      continue;
    }
    if (c === '/' && d !== '/' && d !== '*' && regexMayStart(out)) {
      out += ' ';
      i++;
      let inClass = false;
      while (i < n && src[i] !== '\n' && (inClass || src[i] !== '/')) {
        if (src[i] === '\\' && i + 1 < n && src[i + 1] !== '\n') {
          out += '  ';
          i += 2;
          continue;
        }
        if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        out += blank(src[i] as string);
        i++;
      }
      if (i < n && src[i] === '/') {
        out += '_';
        i++;
      }
    } else if (c === '/' && d === '/') {
      while (i < n && src[i] !== '\n') {
        out += ' ';
        i++;
      }
    } else if (c === '/' && d === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      for (; i < stop; i++) out += blank(src[i] as string);
    } else if (c === "'" || c === '"') {
      const keepSpecifier = /(?:^|[^\w$.])(?:from|import\s*\(?)\s*$/.test(out);
      const start = i;
      i++;
      while (i < n && src[i] !== c && src[i] !== '\n') {
        if (src[i] === '\\' && i + 1 < n) {
          i += 2;
          continue;
        }
        i++;
      }
      const closed = i < n && src[i] === c;
      if (closed) i++;
      if (keepSpecifier) {
        out += src.slice(start, i);
      } else {
        // Leave `_` on the closing quote (matching stripNonCode) so division right after a
        // string literal (e.g. `+"8" / (await import(...))`) is not misread as a regex literal.
        const blankEnd = closed ? i - 1 : i;
        for (let k = start; k < blankEnd; k++) out += blank(src[k] as string);
        if (closed) out += '_';
      }
    } else if (c === '`') {
      inTemplate = true;
      out += ' ';
      i++;
    } else {
      if (templates.length > 0) {
        const top = templates.length - 1;
        if (c === '{') templates[top] = (templates[top] as number) + 1;
        else if (c === '}') {
          if (templates[top] === 0) {
            templates.pop();
            inTemplate = true;
            out += ' ';
            i++;
            continue;
          }
          templates[top] = (templates[top] as number) - 1;
        }
      }
      out += c;
      i++;
    }
  }
  return out;
}

export function checkImports(root: string, pkgs: Pkg[]): string[] {
  const errors: string[] = [];
  for (const p of pkgs) {
    const pkgRoot = resolve(root, p.dir);
    for (const file of listTs(pkgRoot)) {
      const src = stripNonImportCode(readFileSync(file, 'utf8'));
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
