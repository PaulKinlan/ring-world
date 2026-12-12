// Workbench helper for GlassHudPass (`?panels=4&mode=snow|day|night&reducedMotion=0&highContrast=0&visor=0.12`).
// Lets visual inspection & browser tests exercise frosted refraction, sun-tint edge sheen,
// WCAG AA adaptive scrim contrast across snow/day/night backdrops, and HTML-in-Canvas textures.
import type { GlassHudPanelInput } from './glass-hud.ts';
import { createGlassHudPass, type GlassHudPass } from './glass-hud-pass.ts';

export type GlassHudBackdropMode = 'snow' | 'day' | 'night';

export interface GlassHudWorkbenchQuery {
  readonly panels: number;
  readonly mode: GlassHudBackdropMode;
  readonly reducedMotion: boolean;
  readonly highContrast: boolean;
  readonly visorCurvature: number;
}

export function parseGlassHudWorkbenchQuery(search: string): GlassHudWorkbenchQuery {
  const p = new URLSearchParams(search);
  const rawPanels = Number(p.get('panels'));
  const panels =
    p.has('panels') && Number.isFinite(rawPanels)
      ? Math.max(0, Math.min(8, Math.trunc(rawPanels)))
      : 4;
  const rawMode = p.get('mode');
  const mode: GlassHudBackdropMode = rawMode === 'snow' || rawMode === 'night' ? rawMode : 'day';
  const rawVisor = Number(p.get('visor'));
  const visorCurvature =
    p.has('visor') && Number.isFinite(rawVisor) ? Math.max(0, Math.min(0.35, rawVisor)) : 0.08;
  return {
    panels,
    mode,
    reducedMotion: p.get('reducedMotion') === '1',
    highContrast: p.get('highContrast') === '1',
    visorCurvature,
  };
}

/** Deterministic HDR backdrop radiance `[r, g, b]` matching snow glare, mid-day arch, or night sky. */
export function workbenchBackdropColor(
  mode: GlassHudBackdropMode,
): readonly [number, number, number] {
  if (mode === 'snow') return [4.2, 4.4, 4.7];
  if (mode === 'night') return [0.004, 0.006, 0.012];
  return [0.42, 0.56, 0.78];
}

/** Draws a crisp diagnostic HUD panel texture (light glyphs + border accent) onto a 2D canvas. */
export function paintGlassHudSampleCanvas(
  ctx2d: CanvasRenderingContext2D,
  label: string,
  subtitle: string,
): void {
  const w = ctx2d.canvas.width;
  const h = ctx2d.canvas.height;
  ctx2d.clearRect(0, 0, w, h);
  // Subtle translucent fill so shader frosted glass remains visible underneath text.
  ctx2d.fillStyle = 'rgba(14, 22, 34, 0.14)';
  ctx2d.fillRect(0, 0, w, h);
  ctx2d.fillStyle = '#f1f5f9';
  ctx2d.font = '600 18px system-ui, sans-serif';
  ctx2d.textBaseline = 'top';
  ctx2d.fillText(label, 18, 16);
  ctx2d.fillStyle = '#cbd5e1';
  ctx2d.font = '500 13px ui-monospace, monospace';
  ctx2d.fillText(subtitle, 18, 44);
  // Crisp bottom status bar accent.
  ctx2d.fillStyle = 'rgba(125, 211, 252, 0.92)';
  ctx2d.fillRect(18, h - 18, Math.max(24, w - 36), 4);
}

/** Builds up to 8 corner/edge HUD panel descriptors matching a realistic sparse HUD layout. */
export function buildWorkbenchHudPanels(
  textures: readonly GPUTexture[],
  width: number,
  height: number,
  visorCurvature = 0,
): GlassHudPanelInput[] {
  const specs: readonly [string, number, number, number, number, number][] = [
    ['telemetry', 24, 24, 300, 88, 14],
    ['compass', Math.max(24, Math.floor((width - 360) * 0.5)), 20, 360, 56, 22],
    ['ring-clock', Math.max(24, width - 280), 24, 256, 84, 14],
    ['discovery-toast', 24, Math.max(24, height - 116), 340, 92, 16],
    ['altimeter', Math.max(24, width - 252), Math.max(24, height - 116), 228, 92, 16],
    ['nav-pill', 24, 132, 220, 64, 12],
    ['weather-cue', Math.max(24, width - 244), 124, 220, 64, 12],
    [
      'visor-hint',
      Math.max(24, Math.floor((width - 300) * 0.5)),
      Math.max(24, height - 88),
      300,
      64,
      18,
    ],
  ];
  const out: GlassHudPanelInput[] = [];
  const count = Math.min(textures.length, specs.length);
  for (let i = 0; i < count; i++) {
    const tex = textures[i];
    const spec = specs[i];
    if (!tex || !spec) continue;
    out.push({
      id: spec[0],
      rectPx: { x: spec[1], y: spec[2], width: spec[3], height: spec[4] },
      texture: tex,
      cornerRadiusPx: spec[5],
      visorCurvature,
      premultipliedAlpha: true,
      srgbEncoded: true,
    });
  }
  return out;
}

export async function createConfiguredWorkbenchPass(
  device: GPUDevice,
  ring: Parameters<GlassHudPass['init']>[1],
  query: GlassHudWorkbenchQuery,
): Promise<GlassHudPass> {
  const pass = createGlassHudPass();
  await pass.init(device, ring);
  pass.setReducedMotion(query.reducedMotion);
  pass.setHighContrast(query.highContrast);
  return pass;
}
