/**
 * Cloudflare Worker Entrypoint (Workers with Static Assets)
 *
 * Routes `/api/market-validate` (GET/POST) and `/api/economy` (GET) to our hardened
 * PoE 2 edge handlers with Origin-allowlist CORS so GitHub Pages (`luxkao.github.io/poe2lens`)
 * can call this Worker directly as its dynamic backend.
 */

import { handleCorsPreflight } from '../functions/api/cors';
import { onRequestGet as handleEconomy } from '../functions/api/economy';
import { handleMarketValidateRequest } from '../functions/api/market-validate';

interface WorkerEnv {
  ASSETS: {
    fetch(request: Request): Promise<Response>;
  };
  [key: string]: unknown;
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS' && url.pathname.startsWith('/api/')) {
      return handleCorsPreflight(request);
    }

    if (
      url.pathname === '/api/market-validate' &&
      (request.method === 'GET' || request.method === 'POST')
    ) {
      return handleMarketValidateRequest({ request });
    }

    if (url.pathname === '/api/economy' && request.method === 'GET') {
      return handleEconomy({ request });
    }

    return env.ASSETS.fetch(request);
  },
};
