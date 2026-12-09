// Two-slot deferred GPU texture retirement queue (#1284).
// Keeps replaced GPUTexture instances alive across at least one full command-buffer
// submission before calling `.destroy()`, matching ContactShadowPass/AmbientPass.

/** Zero-allocation two-frame deferred `GPUTexture` retirement queue. */
export class DeferredTextureRetirer {
  #prev: GPUTexture[] = [];
  #now: GPUTexture[] = [];

  /** Schedules a replaced texture to be destroyed after two subsequent `flushFrame()` ticks. */
  retire(texture: GPUTexture | null | undefined): void {
    if (texture) this.#now.push(texture);
  }

  /** Destroys textures queued two frames ago and promotes this-frame retirements to `#prev`. */
  flushFrame(): void {
    for (let i = 0; i < this.#prev.length; i++) {
      this.#prev[i]?.destroy();
    }
    this.#prev.length = 0;
    if (this.#now.length > 0) {
      const tmp = this.#prev;
      this.#prev = this.#now;
      this.#now = tmp;
    }
  }

  /** Destroys every queued texture immediately during `destroy()` / `init()` teardown. */
  drain(): void {
    for (let i = 0; i < this.#prev.length; i++) {
      this.#prev[i]?.destroy();
    }
    for (let i = 0; i < this.#now.length; i++) {
      this.#now[i]?.destroy();
    }
    this.#prev.length = 0;
    this.#now.length = 0;
  }
}
