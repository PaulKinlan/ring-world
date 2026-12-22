// Build-only WGSL size trim (#6534). Shader sources reach the bundles as `*.wgsl?raw` string
// literals. At build time this plugin:
// - drops whole-line `//` comments and blank lines (about a fifth of the render WGSL source),
//   preserving indentation for runtime anchors except in three indentation-independent bodies, and
// - exports each shader as a non-inlinable string, so the bundler stops copying a whole shader
//   into every `if (!shader.includes(anchor))` check.
// Together they take the Frame-1 `default-passes` chunk from ~277 to ~172 KiB gzip. Dev,
// workbenches and tests keep the full commented source.
import { readFile } from 'node:fs/promises';
import type { Plugin } from 'vite';

/** Matches `*.wgsl` modules imported with Vite's `?raw` query (alone or among other params). */
const WGSL_RAW_RE = /\.wgsl\?(?:[^#]*&)?raw(?:&|$)/;

/**
 * Prefixes of whole comment lines that runtime code searches for, so they are kept verbatim:
 * `// @...` markers (`groundcover/hiz-cull.ts` slices `rock.wgsl` at `// @rock-lit-begin` / `-end`).
 * `wgsl-strip.test.ts` fails if any other runtime anchor lands on a removed line.
 */
const KEPT_WGSL_COMMENT_PREFIXES: readonly string[] = ['// @'];

/**
 * Sources left byte-for-byte untouched by build stripping. All render WGSL sources now use
 * `// @...` or single-code-line anchors (`#6867`), leaving zero unstripped shaders.
 */
export const UNSTRIPPED_WGSL_FILES: readonly string[] = [];

/** True when `file` (absolute or repo-relative, any separator) is stripped at build time. */
export function stripsWgslFile(file: string): boolean {
  const posix = file.replaceAll('\\', '/');
  return !UNSTRIPPED_WGSL_FILES.some((rel) => posix === rel || posix.endsWith(`/${rel}`));
}

/** True when a trimmed whole-line comment must stay in the stripped output. */
export function keepsWgslCommentLine(trimmed: string): boolean {
  return (
    // Never drop a line that opens or closes a block comment: WGSL block comments nest.
    trimmed.includes('/*') ||
    trimmed.includes('*/') ||
    KEPT_WGSL_COMMENT_PREFIXES.some((prefix) => trimmed.startsWith(prefix))
  );
}

/** True when `stripWgslSource` drops this source line. */
export function isRemovableWgslLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length === 0) return true;
  return trimmed.startsWith('//') && !keepsWgslCommentLine(trimmed);
}

/**
 * Strips unblocked trailing inline `// ...` comments (preserving `// @...` markers and ignoring
 * lines/spans inside block comments) and trims trailing horizontal whitespace, leaving leading
 * indentation intact so indented runtime shader anchors stay exact.
 */
function stripInlineCommentAndTrailingWs(raw: string, blockDepthIn: number): [string, number] {
  let blockDepth = blockDepthIn;
  let cut = raw.length;
  for (let i = 0; i < raw.length; ) {
    if (raw.startsWith('/*', i)) {
      blockDepth += 1;
      i += 2;
    } else if (raw.startsWith('*/', i) && blockDepth > 0) {
      blockDepth -= 1;
      i += 2;
    } else if (blockDepth === 0 && raw.startsWith('//', i)) {
      if (!raw.startsWith('// @', i)) cut = i;
      break;
    } else {
      i += 1;
    }
  }
  return [raw.slice(0, cut).trimEnd(), blockDepth];
}

/**
 * Removes blank lines, whole-line `//` comments, unblocked trailing inline `//` comments, and
 * trailing horizontal whitespace while keeping `// @...` markers, block comments, leading
 * indentation, line order, and trailing newline state intact.
 */
export function stripWgslSource(src: string): string {
  const kept: string[] = [];
  let blockDepth = 0;
  for (const line of src.split('\n')) {
    const cr = line.endsWith('\r');
    const raw = cr ? line.slice(0, -1) : line;
    if (isRemovableWgslLine(raw)) continue;
    const [clean, nextDepth] = stripInlineCommentAndTrailingWs(raw, blockDepth);
    blockDepth = nextDepth;
    if (clean.length === 0) continue;
    kept.push(cr ? `${clean}\r` : clean);
  }
  if (kept.length === 0) return '';
  const body = kept.join('\n');
  return src.endsWith('\n') ? `${body}\n` : body;
}

/** These bodies use only top-level precision aliases or no string substitutions at all. */
const COMPACT_BODY =
  /(?:^|\/)packages\/render\/src\/(?:sky\/sky|atmosphere-hifi\/hifi-sky|water\/water)\.wgsl$/;

export function shippedWgslSource(file: string, src: string): string {
  if (!stripsWgslFile(file)) return src;
  const stripped = stripWgslSource(src);
  if (!COMPACT_BODY.test(file.replaceAll('\\', '/'))) return stripped;
  // Preserve attribute anchors (e.g. @builtin), comment markers and line breaks.
  return stripped.replace(/^[ \t]+(?=[^ \t/@])/gm, '');
}

/** True for module ids `wgslStrip` loads (`/abs/path/x.wgsl?raw`). */
export function isWgslRawId(id: string): boolean {
  return WGSL_RAW_RE.test(id);
}

/**
 * The module `wgslStrip` emits for one shader source. The string is wrapped in `String(...)` so
 * the bundler cannot treat it as an inlinable constant: with a plain `export default "..."`,
 * rolldown's constant inlining copies the whole shader into every `if (!shader.includes(anchor))`
 * check, which shipped `terrain/terrain.wgsl` six times in `default-passes` (#6534).
 */
export function wgslModuleCode(file: string, src: string): string {
  const text = shippedWgslSource(file, src);
  return `export default String(${JSON.stringify(text)});`;
}

/**
 * Vite plugin: loads every `*.wgsl?raw` module in place of Vite's own `?raw` loader
 * (`enforce: 'pre'`), stripped unless listed in `UNSTRIPPED_WGSL_FILES` and always exported as a
 * non-inlinable string (`wgslModuleCode`). Build only; add it to `worker.plugins` too, because
 * worker bundles (the render worker's passes) get their own plugin pipeline.
 */
export function wgslStrip(): Plugin {
  return {
    name: 'arcward-wgsl-strip',
    apply: 'build',
    enforce: 'pre',
    async load(id) {
      if (!isWgslRawId(id)) return null;
      const file = id.slice(0, id.indexOf('?'));
      this.addWatchFile(file);
      const src = await readFile(file, 'utf8');
      return { code: wgslModuleCode(file, src), map: { mappings: '' }, moduleType: 'js' };
    },
  };
}
