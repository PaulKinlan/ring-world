// Pure-CPU deterministic topographic & horizon SVG card renderer for Remote MCP
// (`render_topo_card`, < 5 ms CPU, zero WebGPU, zero external assets, strict XML escaping).
import { type Ground, type RingPos, type RingSpec, TILE_BASE_M, type Water } from '@arcward/core';
import {
  type AgentLocalGrid,
  type AgentPose,
  type AgentRadarItem,
  sampleLocalGrid,
  type World,
} from '@arcward/sim';
import { heightAt, type RingContext } from '@arcward/worldgen';
import {
  describeHabitatGeometry,
  formatHabitatBadge,
  type HabitatGeometryInfo,
} from './habitat.ts';
import { aliasRingKey } from './id-alias.ts';
import { MCP_TOPO_DEFAULT_SIZE_PX, MCP_TOPO_MAX_SIZE_PX, MCP_TOPO_MIN_SIZE_PX } from './types.ts';

export type TopoCardView = 'topdown' | 'horizon';

export interface TopoCardOptions {
  readonly view?: TopoCardView;
  readonly radiusM?: number;
  readonly widthPx?: number;
  readonly heightPx?: number;
  readonly ctx: RingContext;
  readonly ground: Ground;
  readonly water?: Water | null;
  readonly radar?: readonly AgentRadarItem[];
  readonly pose: AgentPose;
}

export interface TopoCardResult {
  readonly view: TopoCardView;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly radiusM: number;
  readonly mimeType: 'image/svg+xml';
  readonly habitat: HabitatGeometryInfo;
  readonly svg: string;
}

function clampInt(raw: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

function escapeXml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function surfaceFill(code: string, elevDeltaM: number): string {
  const shade = Math.max(-1, Math.min(1, elevDeltaM / 80));
  const bump = Math.round(shade * 26);
  const clampByte = (v: number) => Math.max(12, Math.min(244, v));
  let r = 92;
  let g = 132;
  let b = 82;
  switch (code) {
    case 'W':
      r = 34;
      g = 94;
      b = 148;
      break;
    case 'S':
      r = 186;
      g = 166;
      b = 118;
      break;
    case 'R':
      r = 114;
      g = 112;
      b = 118;
      break;
    case 'I':
      r = 208;
      g = 220;
      b = 232;
      break;
    case 'F':
      r = 142;
      g = 128;
      b = 112;
      break;
    case 'B':
      r = 32;
      g = 30;
      b = 40;
      break;
    default:
      // 'G' meadow / grass
      r = 82;
      g = 126;
      b = 76;
      break;
  }
  return `rgb(${clampByte(r + bump)},${clampByte(g + bump)},${clampByte(b + bump)})`;
}

function wrapRingStepPos(
  origin: Readonly<RingPos>,
  ds: number,
  du: number,
  circumferenceM: number,
): RingPos {
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const sTot = origin.s + ds;
  const dTiles = Math.floor(sTot / TILE_BASE_M);
  const tsRaw = origin.ts0 + dTiles;
  const ts0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0
      ? ((tsRaw % tilesPerRing) + tilesPerRing) % tilesPerRing
      : tsRaw;
  return {
    ts0,
    s: sTot - dTiles * TILE_BASE_M,
    u: origin.u + du,
    h: origin.h,
  };
}

function renderTopDownSvg(
  ring: RingSpec,
  grid: AgentLocalGrid,
  pose: AgentPose,
  habitat: HabitatGeometryInfo,
  widthPx: number,
  heightPx: number,
  radiusM: number,
): string {
  const headerH = 26;
  const footerH = 22;
  const pad = 12;
  const mapW = widthPx - pad * 2;
  const mapH = heightPx - headerH - footerH - pad;
  const cellW = mapW / grid.size;
  const cellH = mapH / grid.size;
  const parts: string[] = [];

  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="0 0 ${widthPx} ${heightPx}" role="img" aria-label="Arcward topographic card">`,
  );
  parts.push(`<rect width="${widthPx}" height="${heightPx}" fill="#0d131a"/>`);
  parts.push(
    `<text x="${pad}" y="17" fill="#d7e4f2" font-family="monospace" font-size="11">${escapeXml(
      `${aliasRingKey(ring.name)} · ${formatHabitatBadge(habitat)} · TOPDOWN · R=${Math.round(radiusM)}m · HDG ${Math.round(pose.yawDeg)}°`,
    )}</text>`,
  );

  // Shaded elevation + surface cells (ego-oriented: row 0 = ahead, col 0 = port).
  for (let row = 0; row < grid.size; row++) {
    const y = (headerH + row * cellH).toFixed(1);
    const ch = (cellH + 0.4).toFixed(1);
    for (let col = 0; col < grid.size; col++) {
      const idx = row * grid.size + col;
      const code = grid.surface[idx] ?? 'G';
      const elevM = (grid.elevDeltaDm[idx] ?? 0) * 0.1;
      const fill = surfaceFill(code, elevM);
      const x = (pad + col * cellW).toFixed(1);
      const cw = (cellW + 0.4).toFixed(1);
      parts.push(`<rect x="${x}" y="${y}" width="${cw}" height="${ch}" fill="${fill}"/>`);
      // Highlight contour bands every 15 m elevation step.
      const band = Math.floor(elevM / 15);
      const rightBand =
        col + 1 < grid.size ? Math.floor(((grid.elevDeltaDm[idx + 1] ?? 0) * 0.1) / 15) : band;
      const downBand =
        row + 1 < grid.size
          ? Math.floor(((grid.elevDeltaDm[idx + grid.size] ?? 0) * 0.1) / 15)
          : band;
      if (band !== rightBand) {
        const lx = (pad + (col + 1) * cellW).toFixed(1);
        const ly2 = (headerH + (row + 1) * cellH).toFixed(1);
        parts.push(
          `<line x1="${lx}" y1="${y}" x2="${lx}" y2="${ly2}" stroke="rgba(10,16,22,0.45)" stroke-width="0.8"/>`,
        );
      }
      if (band !== downBand) {
        const lx2 = (pad + (col + 1) * cellW).toFixed(1);
        const ly = (headerH + (row + 1) * cellH).toFixed(1);
        parts.push(
          `<line x1="${x}" y1="${ly}" x2="${lx2}" y2="${ly}" stroke="rgba(10,16,22,0.45)" stroke-width="0.8"/>`,
        );
      }
    }
  }

  // Map border & concentric range ring.
  const cx = pad + mapW * 0.5;
  const cy = headerH + mapH * 0.5;
  parts.push(
    `<rect x="${pad}" y="${headerH}" width="${mapW}" height="${mapH}" fill="none" stroke="#3a4c5e" stroke-width="1"/>`,
  );
  parts.push(
    `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(Math.min(mapW, mapH) * 0.35).toFixed(1)}" fill="none" stroke="rgba(220,240,255,0.22)" stroke-dasharray="3 3" stroke-width="1"/>`,
  );

  // Overlays (landmarks, cairns, echo-stones, explorers).
  for (const ov of grid.overlays) {
    const ox = (pad + (ov.col + 0.5) * cellW).toFixed(1);
    const oy = (headerH + (ov.row + 0.5) * cellH).toFixed(1);
    const color =
      ov.kind === 'cairn'
        ? '#ffcb6b'
        : ov.kind === 'echo_stone'
          ? '#7fdbca'
          : ov.kind === 'explorer'
            ? '#ff757f'
            : '#f8f9fa';
    parts.push(
      `<circle cx="${ox}" cy="${oy}" r="3.2" fill="${color}" stroke="#0d131a" stroke-width="1"/>`,
    );
  }

  // Ego heading chevron at center (always pointing up = forward).
  parts.push(
    `<polygon points="${cx.toFixed(1)},${(cy - 6).toFixed(1)} ${(cx - 4.5).toFixed(1)},${(cy + 4.5).toFixed(1)} ${cx.toFixed(1)},${(cy + 2).toFixed(1)} ${(cx + 4.5).toFixed(1)},${(cy + 4.5).toFixed(1)}" fill="#ffffff" stroke="#0d131a" stroke-width="1"/>`,
  );

  const footY = heightPx - 7;
  parts.push(
    `<text x="${pad}" y="${footY}" fill="#9bb2c9" font-family="monospace" font-size="10">${escapeXml(
      `ALT ${Math.round(pose.pos.h)}m · AGL ${pose.aglM.toFixed(1)}m · ${grid.size}x${grid.size} @ ${grid.stepM}m`,
    )}</text>`,
  );
  parts.push('</svg>');
  return parts.join('');
}

function renderHorizonSvg(
  ring: RingSpec,
  ctx: RingContext,
  pose: AgentPose,
  habitat: HabitatGeometryInfo,
  radar: readonly AgentRadarItem[],
  widthPx: number,
  heightPx: number,
  radiusM: number,
): string {
  const headerH = 26;
  const footerH = 22;
  const pad = 12;
  const plotW = widthPx - pad * 2;
  const plotH = heightPx - headerH - footerH - pad;
  const horizonY = headerH + plotH * 0.54;
  const yawRad = (pose.yawDeg * Math.PI) / 180;
  const fovRad = (110 * Math.PI) / 180;
  const eyeH = pose.pos.h + 1.7;
  const C = ring.circumferenceM;

  const layers = [
    { distM: Math.max(240, Math.min(4_000, radiusM)), fill: '#22364d', stroke: '#4d6f94' },
    { distM: Math.max(100, Math.min(1_200, radiusM * 0.38)), fill: '#2d4b4a', stroke: '#608c84' },
    { distM: Math.max(40, Math.min(320, radiusM * 0.14)), fill: '#3f5f48', stroke: '#7fa885' },
  ];

  const samples = 37;
  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="0 0 ${widthPx} ${heightPx}" role="img" aria-label="Arcward horizon card">`,
  );
  parts.push(`<rect width="${widthPx}" height="${heightPx}" fill="#0d131a"/>`);
  // Sky + subtle ring-arch band in upper sky.
  parts.push(`<rect x="${pad}" y="${headerH}" width="${plotW}" height="${plotH}" fill="#132236"/>`);
  parts.push(
    `<line x1="${pad}" y1="${(headerH + plotH * 0.18).toFixed(1)}" x2="${pad + plotW}" y2="${(headerH + plotH * 0.18).toFixed(1)}" stroke="rgba(210,228,255,0.22)" stroke-width="4"/>`,
  );
  parts.push(
    `<line x1="${pad}" y1="${horizonY.toFixed(1)}" x2="${pad + plotW}" y2="${horizonY.toFixed(1)}" stroke="rgba(255,255,255,0.16)" stroke-dasharray="3 3" stroke-width="1"/>`,
  );

  for (const layer of layers) {
    const pts: string[] = [];
    const baseY = (headerH + plotH).toFixed(1);
    pts.push(`${pad.toFixed(1)},${baseY}`);
    for (let i = 0; i < samples; i++) {
      const frac = i / (samples - 1);
      const angle = yawRad + (frac - 0.5) * fovRad;
      const samplePos = wrapRingStepPos(
        pose.pos,
        Math.cos(angle) * layer.distM,
        Math.sin(angle) * layer.distM,
        C,
      );
      let h = 0;
      try {
        const sampled = heightAt(ctx, samplePos.ts0, samplePos.s, samplePos.u);
        if (Number.isFinite(sampled)) h = sampled;
      } catch {
        h = 0;
      }
      const elevRad = Math.atan2(h - eyeH, layer.distM);
      const clampedElev = Math.max(-0.45, Math.min(0.55, elevRad));
      const x = (pad + frac * plotW).toFixed(1);
      const y = Math.max(
        headerH + 2,
        Math.min(headerH + plotH - 2, horizonY - clampedElev * plotH * 1.1),
      ).toFixed(1);
      pts.push(`${x},${y}`);
    }
    pts.push(`${(pad + plotW).toFixed(1)},${baseY}`);
    parts.push(
      `<polygon points="${pts.join(' ')}" fill="${layer.fill}" stroke="${layer.stroke}" stroke-width="1.1"/>`,
    );
  }

  // Project radar contacts inside the 110° forward FOV onto the horizon strip.
  for (const item of radar.slice(0, 12)) {
    if (Math.abs(item.relBearingDeg) > 55) continue;
    const frac = (item.relBearingDeg + 55) / 110;
    const x = (pad + frac * plotW).toFixed(1);
    const elevRad = Math.atan2(item.elevDeltaM, Math.max(10, item.distM));
    const y = Math.max(
      headerH + 8,
      Math.min(headerH + plotH - 8, horizonY - Math.max(-0.4, Math.min(0.45, elevRad)) * plotH),
    ).toFixed(1);
    const fill =
      item.kind === 'cairn' ? '#ffcb6b' : item.kind === 'echo_stone' ? '#7fdbca' : '#ffffff';
    parts.push(
      `<circle cx="${x}" cy="${y}" r="3" fill="${fill}" stroke="#0d131a" stroke-width="1"/>`,
    );
  }

  parts.push(
    `<rect x="${pad}" y="${headerH}" width="${plotW}" height="${plotH}" fill="none" stroke="#3a4c5e" stroke-width="1"/>`,
  );
  parts.push(
    `<text x="${pad}" y="17" fill="#d7e4f2" font-family="monospace" font-size="11">${escapeXml(
      `${aliasRingKey(ring.name)} · ${formatHabitatBadge(habitat)} · HORIZON · HDG ${Math.round(pose.yawDeg)}°`,
    )}</text>`,
  );
  parts.push(
    `<text x="${pad}" y="${heightPx - 7}" fill="#9bb2c9" font-family="monospace" font-size="10">${escapeXml(
      `ALT ${Math.round(pose.pos.h)}m · R=${Math.round(radiusM)}m · ${radar.length} contacts`,
    )}</text>`,
  );
  parts.push('</svg>');
  return parts.join('');
}

/**
 * Renders a deterministic pure-CPU topographic or horizon SVG card (`< 5 ms`, zero WebGPU).
 */
export function renderTopoCard(world: World, opts: TopoCardOptions): TopoCardResult {
  const ring = world.ring;
  if (!ring) {
    throw new Error('world has no active ring');
  }
  const view: TopoCardView = opts.view === 'horizon' ? 'horizon' : 'topdown';
  const widthPx = clampInt(
    opts.widthPx,
    MCP_TOPO_DEFAULT_SIZE_PX,
    MCP_TOPO_MIN_SIZE_PX,
    MCP_TOPO_MAX_SIZE_PX,
  );
  const heightPx = clampInt(
    opts.heightPx,
    view === 'horizon' ? Math.round(widthPx * 0.625) : widthPx,
    MCP_TOPO_MIN_SIZE_PX,
    MCP_TOPO_MAX_SIZE_PX,
  );
  const radiusM =
    typeof opts.radiusM === 'number' && Number.isFinite(opts.radiusM) && opts.radiusM > 0
      ? Math.max(32, Math.min(8_000, opts.radiusM))
      : view === 'horizon'
        ? 1_200
        : 160;

  const habitat = describeHabitatGeometry(ring, opts.pose.pos);

  if (view === 'horizon') {
    const svg = renderHorizonSvg(
      ring,
      opts.ctx,
      opts.pose,
      habitat,
      opts.radar ?? [],
      widthPx,
      heightPx,
      radiusM,
    );
    return { view, widthPx, heightPx, radiusM, mimeType: 'image/svg+xml', habitat, svg };
  }

  const gridSize = 17;
  const stepM = Math.max(2, Math.round((radiusM * 2) / (gridSize - 1)));
  const grid = sampleLocalGrid(world, {
    size: gridSize,
    stepM,
    ctx: opts.ctx,
    ground: opts.ground,
    water: opts.water ?? null,
  });
  const svg = renderTopDownSvg(ring, grid, opts.pose, habitat, widthPx, heightPx, radiusM);
  return { view, widthPx, heightPx, radiusM, mimeType: 'image/svg+xml', habitat, svg };
}
