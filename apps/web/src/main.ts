// The page entry (index.html). Everything happens in startApp.
import { startApp } from './app.ts';

const canvas = document.getElementById('game') as HTMLCanvasElement;
const message = document.getElementById('boot-message') as HTMLElement;
startApp({ canvas, message });
