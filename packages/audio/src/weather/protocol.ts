// Private worker protocol between `startWeatherAudio` and `'arcward-weather'` AudioWorklet.
import type { WeatherParams } from './types.ts';

export const WEATHER_PROCESSOR = 'arcward-weather';

export interface WeatherWorkletOptions {
  readonly initialParams: WeatherParams;
  readonly seed: number;
}

export type WeatherIn =
  | { type: 'params'; params: Partial<WeatherParams> }
  | { type: 'strike'; distanceM: number; pan: number; intensity: number }
  | { type: 'stats'; id: number }
  | { type: 'stop' };

export interface WeatherWorkletStats {
  blocks: number;
  activeDrops: number;
  pendingThunder: number;
  activeThunder: number;
  totalThunderArrived: number;
}

export type WeatherOut =
  | ({ type: 'stats'; id: number } & WeatherWorkletStats)
  | { type: 'thunderArrive'; distanceM: number; pan: number; intensity: number };
