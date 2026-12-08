// The Worker entry (wrangler.jsonc `main`). A Workers module may export only handlers,
// so the package's public API lives in index.ts instead.
import type { Env } from './env.ts';
import { withHeaders } from './headers.ts';
import { json } from './lib/body.ts';
import { route } from './router.ts';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    let response: Response;
    try {
      response = await route(request, env);
    } catch (e) {
      console.error(JSON.stringify({ arcward: 'collector-error', error: String(e) }));
      response = json({ error: 'internal error' }, 500);
    }
    return withHeaders(response, request, env);
  },
} satisfies ExportedHandler<Env>;
