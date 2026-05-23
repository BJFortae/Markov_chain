import { randomUUID } from 'node:crypto';
import { readJson } from './storage.js';
import { createObservableMarkovService } from './services/observableMarkovService.js';
import { createHiddenRegimeService } from './services/hiddenRegimeService.js';

export function buildApp({
  observableService = createObservableMarkovService(),
  hiddenService = createHiddenRegimeService(),
} = {}) {
  return {
    async handle(req, res) {
      const requestId = randomUUID();
      const url = new URL(req.url, 'http://localhost');

      if (req.method === 'GET' && url.pathname === '/health') {
        return sendJson(res, 200, {
          status: 'ok',
          service: 'markov-chains-service',
          requestId,
          timestamp: new Date().toISOString(),
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/assumptions') {
        return sendJson(res, 200, {
          requestId,
          assumptions: observableService.getAssumptions(),
          stubbedServices: hiddenService.getStubbedServices(),
        });
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/observable/analyze') {
        const payload = await readJson(req);
        const result = observableService.analyze(payload);
        return sendJson(res, 200, { requestId, ...result });
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/hidden-regime/analyze') {
        const payload = await readJson(req);
        const result = hiddenService.analyze(payload);
        return sendJson(res, 200, { requestId, ...result });
      }

      if (req.method === 'POST' && url.pathname === '/api/v2/hidden-regime/analyze') {
        const payload = await readJson(req);
        const result = hiddenService.analyze(payload);
        return sendJson(res, 200, { requestId, ...result });
      }

      if (req.method === 'GET' && url.pathname === '/api/v2/hidden-regime/schema') {
        return sendJson(res, 200, {
          requestId,
          schema: hiddenService.getSchema(),
          assumptions: hiddenService.getAssumptions(),
          productDecisions: hiddenService.getProductDecisions(),
          stubbedServices: hiddenService.getStubbedServices(),
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/docs') {
        return sendJson(res, 200, {
          requestId,
          endpoints: [
            'GET /health',
            'GET /api/v1/assumptions',
            'POST /api/v1/observable/analyze',
            'POST /api/v1/hidden-regime/analyze',
            'POST /api/v2/hidden-regime/analyze',
            'GET /api/v2/hidden-regime/schema',
          ],
        });
      }

      return sendJson(res, 404, {
        requestId,
        error: 'Not Found',
      });
    },
  };
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload, null, 2));
}
