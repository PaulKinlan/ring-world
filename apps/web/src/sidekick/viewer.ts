/** Only the server knows the player behind the HttpOnly identity cookie. */
export async function buildOwner(signal: AbortSignal): Promise<string | undefined> {
  try {
    const response = await fetch('/_/sidekick/build/viewer?flags=sidekick-build', {
      method: 'POST',
      mode: 'same-origin',
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    if (!response.ok) return undefined;
    const { ownerId } = (await response.json()) as { ownerId?: unknown };
    return typeof ownerId === 'string' && /^p_[0-9a-f]{32}$/.test(ownerId) ? ownerId : undefined;
  } catch {
    // A private ring can still run a session-local sidekick offline.
    return undefined;
  }
}
