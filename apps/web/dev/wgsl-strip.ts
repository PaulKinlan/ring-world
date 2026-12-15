// Build-only WGSL size trim (#6534). Shader sources reach the bundles as `*.wgsl?raw` string
// literals. At build time this plugin:
// - drops whole-line `//` comments and blank lines (about a fifth of the render WGSL source),
//   keeping every code line byte-identical so runtime string anchors on code still match, and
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
export const KEPT_WGSL_COMMENT_PREFIXES: readonly string[] = ['// @'];

/**
 * Sources left byte-for-byte untouched because runtime code splices them with multi-line block
 * anchors that include comment or blank lines (found by `wgsl-strip.test.ts`):
 * - `terrain/terrain.wgsl`: `TERRAIN_LAND_SPEC_ANCHOR` (`terrain/shader-compose.ts`) and the
 *   clipmap tail slice (`terrain-clipmap/terrain-shader.ts`).
 * - `groundcover/scatter.wgsl`: the clump-compaction block in `groundcover/hiz-cull.ts`.
 * - `vegetation-look/foliage.wgsl`: the foliage lighting blocks in `vegetation-look/foliage.ts`.
 */
export const UNSTRIPPED_WGSL_FILES: readonly string[] = [
  'packages/render/src/terrain/terrain.wgsl',
  'packages/render/src/groundcover/scatter.wgsl',
  'packages/render/src/vegetation-look/foliage.wgsl',
];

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
 * Removes blank lines and whole-line `//` comments, keeping every other line byte-identical and
 * in order, and keeping the trailing newline if the source had one.
 */
export function stripWgslSource(src: string): string {
  const kept: string[] = [];
  for (const line of src.split('\n')) {
    if (!isRemovableWgslLine(line)) kept.push(line);
  }
  if (kept.length === 0) return '';
  const body = kept.join('\n');
  return src.endsWith('\n') ? `${body}\n` : body;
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
  const text = stripsWgslFile(file) ? stripWgslSource(src) : src;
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
