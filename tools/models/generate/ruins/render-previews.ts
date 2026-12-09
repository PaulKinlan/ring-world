// Writes the kit's preview images: each piece for three cultures, and one culture's pieces
// assembled on the 4 m grid. Run from the repository root:
//   node tools/models/generate/ruins/render-previews.ts [outDir] [seedA,seedB,seedC]
import { mkdirSync } from 'node:fs';
import { buildRuinPiece, RUIN_MODULE_M, RUIN_PIECE_KINDS, ruinFootprint } from './index.ts';
import { joinPath, type Placed, render, sheet, writePng } from './preview.ts';

const outDir = process.argv[2] ?? 'tools/models/generate/ruins/previews';
const seeds = (process.argv[3] ?? '9,1,14').split(',').map((s) => Number(s) >>> 0);
mkdirSync(outDir, { recursive: true });

const W = 520;
const H = 420;
for (const kind of RUIN_PIECE_KINDS) {
  const images = seeds.map((seed) =>
    render([{ mesh: buildRuinPiece(kind, seed), x: 0, z: 0, yaw: 0 }], {
      width: W,
      height: H,
      azimuth: -0.75,
      elevation: kind === 'plinth' ? 0.42 : 0.26,
      zoom: kind === 'plinth' ? 0.8 : 0.95,
    }),
  );
  const s = sheet(images, W, H, seeds.length);
  writePng(joinPath(outDir, `${kind}.png`), s.rgba, s.width, s.height);
}

// One culture assembled: wall, arch, wall in a line, towers at the ends, a plinth in front.
for (const seed of seeds) {
  const m = RUIN_MODULE_M;
  const tower = ruinFootprint('tower', seed).x;
  const plinth = ruinFootprint('plinth', seed).x;
  const towerX = 2 * m + (tower * m) / 2;
  const scene: Placed[] = [
    { mesh: buildRuinPiece('arch', seed), x: 0, z: 0, yaw: 0 },
    { mesh: buildRuinPiece('wall', seed), x: -1.5 * m, z: 0, yaw: 0 },
    { mesh: buildRuinPiece('wall', seed), x: 1.5 * m, z: 0, yaw: Math.PI },
    { mesh: buildRuinPiece('tower', seed), x: -towerX, z: 0, yaw: 0 },
    { mesh: buildRuinPiece('tower', seed), x: towerX, z: 0, yaw: Math.PI / 2 },
    {
      mesh: buildRuinPiece('plinth', seed),
      x: 0,
      z: -(m / 2 + 1.5 * m + ((plinth - 1) * m) / 2),
      yaw: 0,
    },
  ];
  const img = render(scene, {
    width: 1100,
    height: 560,
    azimuth: -0.55,
    elevation: 0.3,
    zoom: 0.72,
  });
  writePng(joinPath(outDir, `lineup-${seed}.png`), img, 1100, 560);
}
