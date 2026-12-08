/** How lit a place is (09 in the plan). Local frame: x = +s (spin), y = +u (across), z = up (toward the axis). */
export interface LightSample {
  sunDirLocal: [number, number, number];
  /** 0 = star fully hidden, 1 = fully visible; partial during plate eclipses. */
  sunVisible: number;
  /** Diffuse sky light, 0..1. */
  skyLight: number;
}
