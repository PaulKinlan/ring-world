// render-compat-depth-copy (#7358): the shader side of reading scene depth on a WebGPU
// compatibility device. Loaded only there: `createGpu` imports it once it has a
// compatibility device, before any pass builds a shader, so full devices never download it
// (it stays out of the Frame-1 default-passes chunk). `registerSceneDepthCompat` gives
// `adaptSceneDepthWgsl` (`scene-depth.ts`) its rewrite for the compatibility level.
import type { FeatureLevel } from '../device/feature-level.ts';
import depthCopyWgsl from '../wgsl/depth-copy.wgsl?raw';
import { setCompatSceneDepthAdapter } from './scene-depth.ts';

/** The WGSL helper with the type and load for `level` (see `wgsl/depth-copy.wgsl`). */
export function sceneDepthWgsl(level: FeatureLevel): string {
  const copy = level === 'compatibility';
  return depthCopyWgsl
    .replaceAll('SCENE_DEPTH_TEXTURE', copy ? 'texture_2d<f32>' : 'texture_depth_2d')
    .replaceAll('SCENE_DEPTH_LOAD', copy ? 'textureLoad(t, px, 0).x' : 'textureLoad(t, px, 0)');
}

/** Splits the text between a call's parentheses at its top-level commas. */
function splitArgs(inner: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      out.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(inner.slice(start).trim());
  return out;
}

/** Rewrites every `fn(name, ...)` call in `code` with `rewrite(args)`. */
function rewriteCalls(code: string, fn: string, name: string, rewrite: (args: string[]) => string) {
  const head = new RegExp(`\\b${fn}\\s*\\(\\s*${name}\\s*,`, 'g');
  let out = '';
  let last = 0;
  for (let m = head.exec(code); m; m = head.exec(code)) {
    const open = code.indexOf('(', m.index);
    let depth = 0;
    let close = -1;
    for (let i = open; i < code.length; i++) {
      if (code[i] === '(') depth++;
      else if (code[i] === ')' && --depth === 0) {
        close = i;
        break;
      }
    }
    if (close < 0) break;
    out += code.slice(last, m.index) + rewrite(splitArgs(code.slice(open + 1, close)));
    last = close + 1;
    head.lastIndex = close + 1;
  }
  return out + code.slice(last);
}

/**
 * A pass's whole shader, made to read scene depth through the helper: for each texture in `names`, its `texture_depth_2d` declaration becomes
 * `SceneDepthTexture`, `textureLoad(name, px, level)` becomes `sceneDepthLoad(name, px)` and
 * `textureGather(name, s, uv)` gathers component 0 of the copy.
 */
function adaptCompat(code: string, names: readonly string[]): string {
  let out = code;
  for (const name of names) {
    // Composed shaders also pass depth to helpers such as upsampleAmbientR8.
    out = out.replace(
      new RegExp(`(\\b${name}\\s*:\\s*)texture_depth_2d\\b`, 'g'),
      '$1SceneDepthTexture',
    );
    out = rewriteCalls(out, 'textureLoad', name, (a) => `sceneDepthLoad(${a[0]}, ${a[1]})`);
    out = rewriteCalls(out, 'textureGather', name, (a) => `textureGather(0, ${a.join(', ')})`);
  }
  // WGSL declarations can follow their uses, but enable directives must come first.
  return `${out}\n${sceneDepthWgsl('compatibility')}`;
}

/** Registers the rewrite with `adaptSceneDepthWgsl`. Called by `createGpu` on a compatibility device. */
export function registerSceneDepthCompat(): void {
  setCompatSceneDepthAdapter(adaptCompat);
}
