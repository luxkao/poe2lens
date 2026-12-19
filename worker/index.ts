/**
 * Cloudflare Worker Entrypoint (Workers with Static Assets)
 *
 * Routes `/api/market-validate` and `/api/economy` to our PoE 2 edge handlers
 * and serves the static PWA bundle (`./dist`) via `env.ASSETS`.
 */

import { onRequestGet as handleEconomy } from '../functions/api/economy';
import { onRequestGet as handleMarketValidate } from '../functions/api/market-validate';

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
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
        },
      });
    }

    if (url.pathname === '/api/market-validate' && request.method === 'GET') {
      return handleMarketValidate({ request });
    }

    if (url.pathname === '/api/economy' && request.method === 'GET') {
      return handleEconomy({ request });
    }

    return env.ASSETS.fetch(request);
  },
};
