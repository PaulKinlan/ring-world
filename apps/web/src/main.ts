// The page entry (index.html). The walking skeleton starts the real page with the
// feature flags in ?flags= (src/skeleton/wire.ts); startApp does the boot.
import { startSkeleton } from './skeleton/wire.ts';

const canvas = document.getElementById('game') as HTMLCanvasElement;
const message = document.getElementById('boot-message') as HTMLElement;
startSkeleton({ canvas, message });
