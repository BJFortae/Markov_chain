import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson } from './storage.js';
import { createObservableMarkovService } from './services/observableMarkovService.js';
import { createHiddenRegimeService } from './services/hiddenRegimeService.js';
import { createTimeSeriesDiagnosticsService } from './services/timeSeriesDiagnosticsService.js';
import { createMysqlMarketDataService } from './services/mysqlMarketDataService.js';
import { createAdfService } from './services/adfService.js';
import { createArimaService } from './services/arimaService.js';
import { createGarchService } from './services/garchService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const STATIC_FILES = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }],
]);

export function buildApp({
  observableService = createObservableMarkovService(),
  hiddenService = createHiddenRegimeService(),
  timeSeriesService = createTimeSeriesDiagnosticsService(),
  marketDataService = createMysqlMarketDataService(),
  adfService = createAdfService(),
  arimaService = createArimaService(),
  garchService = createGarchService(),
} = {}) {
  return {
    async handle(req, res) {
      const requestId = randomUUID();
      const url = new URL(req.url, 'http://localhost');

      try {
        if (req.method === 'GET' && STATIC_FILES.has(url.pathname)) {
          return sendStatic(res, STATIC_FILES.get(url.pathname));
        }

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

        if (req.method === 'POST' && url.pathname === '/api/v1/time-series/diagnose') {
          const payload = await readJson(req);
          const result = timeSeriesService.diagnose(payload);
          return sendJson(res, 200, { requestId, ...result });
        }

        if (req.method === 'POST' && url.pathname === '/api/v1/time-series/forecast') {
          const payload = await readJson(req);
          const result = timeSeriesService.forecastContract(payload);
          return sendJson(res, 200, { requestId, ...result });
        }

        if (req.method === 'POST' && url.pathname === '/api/v1/adf/test') {
          const payload = await readJson(req);
          const result = adfService.test(payload);
          return sendJson(res, 200, { requestId, ...result });
        }

        if (req.method === 'POST' && url.pathname === '/api/v1/arima/forecast') {
          const payload = await readJson(req);
          const result = arimaService.forecast(payload);
          return sendJson(res, 200, { requestId, ...result });
        }

        if (req.method === 'POST' && url.pathname === '/api/v1/garch/forecast') {
          const payload = await readJson(req);
          const result = garchService.forecast(payload);
          return sendJson(res, 200, { requestId, ...result });
        }

        if (req.method === 'POST' && url.pathname === '/api/v1/market-data/mysql/prepare') {
          const payload = await readJson(req);
          const result = await marketDataService.prepare(payload);
          return sendJson(res, 200, { requestId, ...result });
        }

        if (req.method === 'POST' && url.pathname === '/api/v1/reports/mysql/regime') {
          const payload = await readJson(req);
          const prepared = await marketDataService.prepare(payload.marketData ?? payload);
          const observable = observableService.analyze({
            ...prepared.payloads.observable,
            config: payload.observableConfig,
          });
          const timeSeries = timeSeriesService.diagnose({
            ...prepared.payloads.timeSeriesDiagnostics,
            config: payload.timeSeriesConfig,
          });
          const adf = adfService.test({
            ...prepared.payloads.timeSeriesDiagnostics,
            config: payload.adfConfig,
          });
          const arima = arimaService.forecast({
            ...prepared.payloads.timeSeriesDiagnostics,
            config: payload.arimaConfig ?? { forecastHorizon: payload.hiddenRegimeConfig?.forecastHorizon },
          });
          const garch = garchService.forecast({
            ...prepared.payloads.timeSeriesDiagnostics,
            config: payload.garchConfig ?? { forecastHorizon: payload.hiddenRegimeConfig?.forecastHorizon },
          });
          const hiddenRegime = hiddenService.analyze({
            ...prepared.payloads.hiddenRegimeV2,
            states: payload.hiddenRegimeStates,
            modelConfig: {
              ...prepared.payloads.hiddenRegimeV2.modelConfig,
              ...payload.hiddenRegimeConfig,
            },
          });

          return sendJson(res, 200, {
            requestId,
            model: 'mysql-regime-report',
            source: 'mysql',
            inputSummary: {
              rowCount: prepared.rowCount,
              range: prepared.range,
            },
            currentState: observable.currentState,
            observable,
            timeSeries,
            adf,
            arima,
            garch,
            hiddenRegime,
            warnings: collectWarnings(prepared, observable, timeSeries, hiddenRegime),
          });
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
              'POST /api/v1/time-series/diagnose',
              'POST /api/v1/time-series/forecast',
              'POST /api/v1/adf/test',
              'POST /api/v1/arima/forecast',
              'POST /api/v1/garch/forecast',
              'POST /api/v1/market-data/mysql/prepare',
              'POST /api/v1/reports/mysql/regime',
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
      } catch (error) {
        return sendJson(res, error.statusCode || 500, {
          requestId,
          error: error.message || 'Internal Server Error',
        });
      }
    },
  };
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload, null, 2));
}

async function sendStatic(res, asset) {
  try {
    const filePath = path.join(PUBLIC_DIR, asset.file);
    const contents = await readFile(filePath);
    res.writeHead(200, { 'content-type': asset.type });
    res.end(contents);
  } catch {
    sendJson(res, 404, { error: 'Not Found' });
  }
}

function collectWarnings(...sections) {
  return sections.flatMap((section) => (Array.isArray(section?.warnings) ? section.warnings : []));
}
