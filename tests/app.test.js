import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../lib/app.js';
import { loadLocalEnv } from '../lib/env.js';
import { buildSelectSql, createMysqlMarketDataService } from '../lib/services/mysqlMarketDataService.js';

async function startServer() {
  const app = buildApp();
  const server = http.createServer((req, res) => app.handle(req, res));
  server.listen(0);
  await once(server, 'listening');
  const { port } = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
  };
}

async function startServerWithApp(app) {
  const server = http.createServer((req, res) => app.handle(req, res));
  server.listen(0);
  await once(server, 'listening');
  const { port } = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
  };
}

test('health endpoint responds ok', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/health`);
    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.status, 'ok');
  } finally {
    server.close();
  }
});

test('loads local env files without overwriting existing environment variables', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'markov-env-'));
  const envPath = path.join(tmpDir, '.env.local');
  const previousDatabase = process.env.MYSQL_DATABASE;
  const previousUser = process.env.MYSQL_USER;
  process.env.MYSQL_DATABASE = 'already_set';
  delete process.env.MYSQL_USER;

  try {
    await writeFile(envPath, 'MYSQL_DATABASE=from_file\nMYSQL_USER=root\nMYSQL_PASSWORD=\"\"\n');
    loadLocalEnv(envPath);
    assert.equal(process.env.MYSQL_DATABASE, 'already_set');
    assert.equal(process.env.MYSQL_USER, 'root');
  } finally {
    if (previousDatabase === undefined) {
      delete process.env.MYSQL_DATABASE;
    } else {
      process.env.MYSQL_DATABASE = previousDatabase;
    }
    if (previousUser === undefined) {
      delete process.env.MYSQL_USER;
    } else {
      process.env.MYSQL_USER = previousUser;
    }
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('serves the regime dashboard UI', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    const html = await response.text();
    assert.match(html, /SPX Regime Dashboard/);
    assert.match(html, /report-form/);
  } finally {
    server.close();
  }
});

test('serves dashboard assets', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const [cssResponse, jsResponse] = await Promise.all([fetch(`${baseUrl}/styles.css`), fetch(`${baseUrl}/app.js`)]);
    assert.equal(cssResponse.status, 200);
    assert.equal(jsResponse.status, 200);
    assert.match(cssResponse.headers.get('content-type'), /text\/css/);
    assert.match(jsResponse.headers.get('content-type'), /text\/javascript/);
  } finally {
    server.close();
  }
});

test('observable analysis returns transition matrix and forecasts', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/api/v1/observable/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prices: [100, 101, 102, 104, 107, 110, 108, 106, 105, 107, 109, 112, 115, 116, 117, 118, 119, 118, 120, 122, 125, 127, 126],
        config: { lookbackPeriod: 3, forecastSteps: 3, bullThreshold: 0.015, bearThreshold: -0.015 },
      }),
    });

    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.model, 'observable-markov-chain');
    assert.equal(Array.isArray(json.transitionMatrix), true);
    assert.equal(typeof json.multiStepForecast.mostLikelyState, 'string');
  } finally {
    server.close();
  }
});

test('observable analysis keeps sparse transition matrices stochastic and warns', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/api/v1/observable/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prices: [100, 103, 106, 109, 112, 116],
        config: { lookbackPeriod: 1, forecastSteps: 3, bullThreshold: 0.01, bearThreshold: -0.01 },
      }),
    });

    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.transitionMatrix.length, 3);
    for (const row of json.transitionMatrix) {
      assert.equal(round(row.reduce((sum, value) => sum + value, 0)), 1);
    }
    assert.ok(Math.abs(Object.values(json.stationaryDistribution).reduce((sum, value) => sum + value, 0) - 1) < 0.00001);
    assert.ok(json.warnings.some((warning) => warning.includes('No outgoing transitions observed')));
    assert.ok(json.transitionDiagnostics.rows.some((row) => row.fallbackApplied === 'self'));
  } finally {
    server.close();
  }
});

test('observable analysis supports Laplace smoothing for observed transition rows', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/api/v1/observable/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prices: [100, 103, 106, 109, 112, 116],
        config: {
          lookbackPeriod: 1,
          forecastSteps: 2,
          bullThreshold: 0.01,
          bearThreshold: -0.01,
          smoothingAlpha: 1,
        },
      }),
    });

    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.transitionDiagnostics.smoothingAlpha, 1);
    assert.deepEqual(
      json.transitionMatrix[0].map((value) => round(value)),
      [0.714286, 0.142857, 0.142857],
    );
  } finally {
    server.close();
  }
});

test('time-series diagnostics returns return, volatility, and autocorrelation summaries', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/api/v1/time-series/diagnose`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prices: [100, 101, 100.5, 102, 103.5, 102.8, 104, 105.2, 104.7, 106, 107.4, 108],
        volume: [1000, 1100, 1050, 1200, 1250, 1230, 1300, 1400, 1380, 1500, 1600, 1620],
        config: { rollingWindow: 3, autocorrelationLags: [1, 3], includeSeries: true },
      }),
    });

    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.model, 'time-series-diagnostics');
    assert.equal(json.status, 'diagnostics-only-no-adf-arima-or-garch-fit');
    assert.equal(json.inputSummary.priceCount, 12);
    assert.equal(json.inputSummary.returnCount, 11);
    assert.equal(json.inputSummary.hasVolume, true);
    assert.equal(json.transformations.logReturns.count, 11);
    assert.equal(json.transformations.rollingVolatility.count, 9);
    assert.equal(typeof json.autocorrelation.lag_1.value, 'number');
    assert.equal(json.stationarityDiagnostics.adfImplemented, false);
    assert.equal(json.volatilityDiagnostics.garchImplemented, false);
    assert.ok(json.recommendedFeaturesForHiddenRegime.includes('logReturn_1'));
    assert.equal(json.derivedSeries.logReturns.length, 11);
  } finally {
    server.close();
  }
});

test('time-series diagnostics warns on price-only short samples', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/api/v1/time-series/diagnose`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prices: [100, 101, 102, 101.5, 103, 104, 103.5],
        config: { rollingWindow: 3 },
      }),
    });

    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.inputSummary.hasVolume, false);
    assert.ok(json.warnings.some((warning) => warning.includes('Raw prices are accepted')));
    assert.ok(json.warnings.some((warning) => warning.includes('fewer than 60 prices')));
    assert.ok(json.warnings.some((warning) => warning.includes('No volume series supplied')));
  } finally {
    server.close();
  }
});

test('time-series forecast endpoint returns ARIMA/GARCH contract without fitted forecasts', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/api/v1/time-series/forecast`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prices: [100, 101, 100.5, 102, 103.5, 102.8, 104, 105.2, 104.7, 106, 107.4, 108],
        config: {
          requestedModels: ['arima', 'garch'],
          trainingWindow: 8,
          forecastHorizon: 1,
          arimaOrder: [1, 0, 1],
          garchOrder: [1, 1],
        },
      }),
    });

    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.model, 'time-series-forecast-contract');
    assert.equal(json.status, 'planned-contract-no-arima-or-garch-fit');
    assert.equal(json.plannedModels.arima.status, 'planned-not-implemented');
    assert.equal(json.plannedModels.garch.status, 'planned-not-implemented');
    assert.equal(json.dataReadiness.usesReturnsInsteadOfPrices, true);
    assert.equal(json.validationPlan.method, 'walk-forward');
    assert.ok(json.warnings.some((warning) => warning.includes('does not fit ARIMA or GARCH')));
    assert.equal(Object.hasOwn(json, 'forecast'), false);
  } finally {
    server.close();
  }
});

test('time-series forecast endpoint rejects insufficient training samples', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/api/v1/time-series/forecast`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prices: [100, 101, 102],
        config: { trainingWindow: 8 },
      }),
    });

    assert.equal(response.status, 400);
    const json = await response.json();
    assert.ok(json.error.includes('prices must contain at least'));
  } finally {
    server.close();
  }
});

test('ADF endpoint returns stationarity diagnostics', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/api/v1/adf/test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prices: Array.from({ length: 80 }, (_, index) => 100 + index + Math.sin(index)),
        config: { series: 'logReturn', lags: 1 },
      }),
    });

    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.model, 'augmented-dickey-fuller');
    assert.equal(typeof json.testStatistic, 'number');
    assert.equal(typeof json.stationaryAt5Percent, 'boolean');
  } finally {
    server.close();
  }
});

test('ARIMA endpoint returns directional forecast context', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/api/v1/arima/forecast`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prices: Array.from({ length: 80 }, (_, index) => 100 + index * 0.2 + Math.sin(index / 3)),
        config: { target: 'logReturn', p: 1, d: 0, q: 1, forecastHorizon: 5 },
      }),
    });

    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.model, 'arima-lite');
    assert.equal(json.forecast.steps, 5);
    assert.equal(json.forecast.values.length, 5);
    assert.ok(['positive', 'negative'].includes(json.forecast.direction));
  } finally {
    server.close();
  }
});

test('GARCH endpoint returns volatility forecast context', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/api/v1/garch/forecast`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prices: Array.from({ length: 80 }, (_, index) => 100 + index * 0.3 + Math.sin(index) * (index % 7)),
        config: { forecastHorizon: 5 },
      }),
    });

    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.model, 'garch-1-1-lite');
    assert.equal(json.forecast.steps, 5);
    assert.equal(json.forecast.volatility.length, 5);
    assert.ok(['rising', 'falling_or_stable'].includes(json.forecast.direction));
  } finally {
    server.close();
  }
});

test('mysql market data route returns prepared analysis payloads', async () => {
  const app = buildApp({
    marketDataService: {
      async prepare(payload) {
        return {
          model: 'mysql-market-data-prepare',
          source: 'mysql',
          config: payload,
          rowCount: 2,
          range: { start: '2026-05-20', end: '2026-05-21' },
          prices: [100, 101],
          volume: [1000, 1200],
          ohlcv: [
            { date: '2026-05-20', open: 99, high: 101, low: 98, close: 100, volume: 1000, dailyReturn: 0.01 },
            { date: '2026-05-21', open: 100, high: 102, low: 99, close: 101, volume: 1200, dailyReturn: 0.01 },
          ],
          payloads: {
            observable: { prices: [100, 101] },
            timeSeriesDiagnostics: { prices: [100, 101], volume: [1000, 1200] },
            hiddenRegimeV2: { observations: [], modelConfig: { expectedFeatures: [] } },
          },
        };
      },
    },
  });
  const { server, baseUrl } = await startServerWithApp(app);
  try {
    const response = await fetch(`${baseUrl}/api/v1/market-data/mysql/prepare`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ table: 'spx_daily', limit: 2 }),
    });

    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.model, 'mysql-market-data-prepare');
    assert.deepEqual(json.payloads.observable.prices, [100, 101]);
    assert.deepEqual(json.payloads.timeSeriesDiagnostics.volume, [1000, 1200]);
  } finally {
    server.close();
  }
});

test('mysql market data SQL inlines validated limit instead of binding it', () => {
  const { sql, params } = buildSelectSql({
    table: 'spx_daily',
    columns: {
      date: 'date',
      open: 'open',
      high: 'high',
      low: 'low',
      close: 'close',
      volume: 'volume',
      dailyReturn: 'daily_return',
    },
    startDate: '2024-01-01',
    endDate: '2024-12-31',
    limit: 500,
    includeNullClose: false,
  });

  assert.match(sql, /LIMIT 500/);
  assert.equal(sql.includes('LIMIT ?'), false);
  assert.deepEqual(params, ['2024-01-01', '2024-12-31']);
});

test('mysql market data service uses text query protocol for local reads', async () => {
  const calls = [];
  const mysqlClient = {
    createPool() {
      return {
        async query(sql, params) {
          calls.push({ method: 'query', sql, params });
          return [
            [
              { date: '2026-05-20', open: 99, high: 101, low: 98, close: 100, volume: 1000, daily_return: 0.01 },
              { date: '2026-05-21', open: 100, high: 102, low: 99, close: 101, volume: 1200, daily_return: 0.01 },
            ],
          ];
        },
        async end() {},
      };
    },
  };
  const service = createMysqlMarketDataService(undefined, mysqlClient);
  const previousDatabase = process.env.MYSQL_DATABASE;
  const previousUser = process.env.MYSQL_USER;
  process.env.MYSQL_DATABASE = 'trading_research';
  process.env.MYSQL_USER = 'root';

  try {
    const result = await service.prepare({ limit: 2 });
    assert.equal(result.rowCount, 2);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'query');
    assert.match(calls[0].sql, /LIMIT 2/);
  } finally {
    if (previousDatabase === undefined) {
      delete process.env.MYSQL_DATABASE;
    } else {
      process.env.MYSQL_DATABASE = previousDatabase;
    }
    if (previousUser === undefined) {
      delete process.env.MYSQL_USER;
    } else {
      process.env.MYSQL_USER = previousUser;
    }
  }
});

test('mysql regime report runs prepared data through all analysis services', async () => {
  const app = buildApp({
    marketDataService: {
      async prepare() {
        const prices = Array.from({ length: 40 }, (_, index) => 100 + index + Math.sin(index / 3));
        const volume = prices.map((_, index) => 1000 + index * 10);
        return {
          model: 'mysql-market-data-prepare',
          source: 'mysql',
          rowCount: prices.length,
          range: { start: '2026-04-01', end: '2026-05-03' },
          prices,
          volume,
          ohlcv: [],
          payloads: {
            observable: { prices },
            timeSeriesDiagnostics: { prices, volume },
            hiddenRegimeV2: {
              observations: [
                {
                  timestamp: '2026-05-03T00:00:00Z',
                  features: {
                    return_1: 0.01,
                    return_20: 0.1,
                    logReturn_1: 0.00995,
                    rollingVolatility_20: 0.02,
                    volumeZScore_20: 1,
                  },
                },
              ],
              modelConfig: {
                expectedFeatures: ['return_1', 'return_20', 'logReturn_1', 'rollingVolatility_20', 'volumeZScore_20'],
              },
            },
          },
        };
      },
    },
  });
  const { server, baseUrl } = await startServerWithApp(app);
  try {
    const response = await fetch(`${baseUrl}/api/v1/reports/mysql/regime`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        marketData: { limit: 40 },
        observableConfig: { lookbackPeriod: 3, forecastSteps: 2, smoothingAlpha: 0.25 },
        timeSeriesConfig: { rollingWindow: 3 },
        hiddenRegimeStates: ['risk_on', 'risk_off', 'transition'],
        hiddenRegimeConfig: { forecastHorizon: 2 },
      }),
    });

    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.model, 'mysql-regime-report');
    assert.equal(json.inputSummary.rowCount, 40);
    assert.equal(json.observable.model, 'observable-markov-chain');
    assert.equal(json.timeSeries.model, 'time-series-diagnostics');
    assert.equal(json.adf.model, 'augmented-dickey-fuller');
    assert.equal(json.arima.model, 'arima-lite');
    assert.equal(json.garch.model, 'garch-1-1-lite');
    assert.equal(json.hiddenRegime.model, 'hidden-regime-v2-proxy');
    assert.equal(typeof json.currentState, 'string');
    assert.ok(Array.isArray(json.warnings));
  } finally {
    server.close();
  }
});

test('hidden regime v1 endpoint returns explicit stub metadata', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/api/v1/hidden-regime/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        emissions: [
          { momentum: 0.2, volatility: 0.1, creditSpread: 0.05, liquidityStress: 0.01 },
          { momentum: 0.8, volatility: 0.1, creditSpread: 0.05, liquidityStress: 0.03 },
        ],
      }),
    });

    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.status, 'stubbed-service-with-deterministic-proxy');
    assert.equal(json.version, '1.x-compat');
    assert.ok(json.stubbedServices.length >= 1);
  } finally {
    server.close();
  }
});

function round(value) {
  return Number(value.toFixed(6));
}

test('hidden regime v2 endpoint returns schema-aware proxy analysis', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/api/v2/hidden-regime/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        observations: [
          {
            timestamp: '2026-05-18T00:00:00Z',
            features: {
              momentum: 0.42,
              realizedVolatility: 0.19,
              creditSpread: 0.07,
              liquidityStress: 0.04,
              termStructureSlope: 0.11,
              volumeImpulse: 0.09,
            },
          },
          {
            timestamp: '2026-05-19T00:00:00Z',
            features: {
              momentum: 0.58,
              realizedVolatility: 0.16,
              creditSpread: 0.05,
              liquidityStress: 0.03,
              termStructureSlope: 0.14,
              volumeImpulse: 0.12,
            },
          },
        ],
        modelConfig: {
          forecastHorizon: 4,
          smoothingWindow: 3,
        },
      }),
    });

    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.model, 'hidden-regime-v2-proxy');
    assert.equal(json.version, '2.0');
    assert.equal(json.featureCoverage.expectedFeatureCount >= 1, true);
    assert.equal(json.forecastDistribution.steps, 4);
    assert.equal(json.hmmContract.training.algorithm, 'baum-welch');
    assert.equal(json.hmmContract.training.implemented, false);
    assert.equal(json.hmmContract.decoding.viterbiImplemented, false);
    assert.ok(Array.isArray(json.productDecisions));
  } finally {
    server.close();
  }
});

test('hidden regime v2 can train a real diagonal Gaussian HMM', async () => {
  const { server, baseUrl } = await startServer();
  const observations = Array.from({ length: 60 }, (_, index) => {
    const bucket = index % 30;
    const riskOn = bucket < 10;
    const riskOff = bucket >= 10 && bucket < 20;
    return {
      timestamp: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
      features: {
        return_1: riskOn ? 0.01 + index * 0.00001 : riskOff ? -0.01 - index * 0.00001 : 0.0005,
        rollingVolatility_20: riskOff ? 0.03 : riskOn ? 0.01 : 0.018,
        volumeZScore_20: riskOff ? 1.2 : riskOn ? -0.2 : 0.3,
      },
    };
  });

  try {
    const response = await fetch(`${baseUrl}/api/v2/hidden-regime/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        observations,
        states: ['risk_on', 'risk_off', 'transition'],
        modelConfig: {
          inferenceMode: 'hmm',
          decodeMethod: 'viterbi',
          forecastHorizon: 3,
          maxIterations: 8,
          expectedFeatures: ['return_1', 'rollingVolatility_20', 'volumeZScore_20'],
        },
      }),
    });

    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.model, 'hidden-regime-v2-gaussian-hmm');
    assert.equal(json.status, 'trained-diagonal-gaussian-hmm');
    assert.equal(json.hmmContract.training.implemented, true);
    assert.equal(json.hmmContract.decoding.viterbiImplemented, true);
    assert.equal(json.decodedPath.length, observations.length);
    assert.equal(json.modelParameters.emissions.length, 3);
    assert.equal(json.calibration.method, 'emission-risk-profile');
    assert.equal(typeof json.calibration.semanticToRawState.risk_on, 'number');
    assert.equal(typeof json.calibration.semanticToRawState.risk_off, 'number');
    assert.ok(json.calibration.profiles.every((profile) => profile.assignedState));
    for (const row of json.transitionMatrix) {
      assert.ok(Math.abs(row.reduce((sum, value) => sum + value, 0) - 1) < 0.00001);
    }
    assert.ok(Math.abs(Object.values(json.currentRegimeProbabilities).reduce((sum, value) => sum + value, 0) - 1) < 0.00001);
  } finally {
    server.close();
  }
});

test('hidden regime v2 supports dynamic state counts with valid probability shapes', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/api/v2/hidden-regime/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        observations: [
          {
            timestamp: '2026-05-20T00:00:00Z',
            features: {
              momentum: 0.2,
              realizedVolatility: 0.1,
              fundingSpread: 0.02,
            },
          },
        ],
        states: ['risk_on', 'risk_off', 'chop', 'panic'],
        modelConfig: {
          forecastHorizon: 2,
          smoothingWindow: 2,
          expectedFeatures: ['momentum', 'realizedVolatility', 'fundingSpread'],
        },
      }),
    });

    assert.equal(response.status, 200);
    const json = await response.json();
    assert.deepEqual(Object.keys(json.currentRegimeProbabilities), ['risk_on', 'risk_off', 'chop', 'panic']);
    assert.equal(json.transitionMatrixProxy.length, 4);
    for (const row of json.transitionMatrixProxy) {
      assert.equal(row.length, 4);
      assert.ok(Math.abs(row.reduce((sum, value) => sum + value, 0) - 1) < 0.00001);
    }
    assert.ok(Math.abs(Object.values(json.currentRegimeProbabilities).reduce((sum, value) => sum + value, 0) - 1) < 0.00001);
    assert.equal(json.hmmContract.stateCount, 4);
  } finally {
    server.close();
  }
});

test('hidden regime v2 rejects invalid single-state HMM contracts', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/api/v2/hidden-regime/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        observations: [
          {
            timestamp: '2026-05-20T00:00:00Z',
            features: { momentum: 0.2 },
          },
        ],
        states: ['only_state'],
      }),
    });

    assert.equal(response.status, 400);
    const json = await response.json();
    assert.equal(json.error, 'states must contain at least 2 labels');
  } finally {
    server.close();
  }
});

test('hidden regime v2 schema endpoint returns assumptions and schema', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/api/v2/hidden-regime/schema`);
    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.schema.version, '2.0');
    assert.equal(json.schema.request.properties.modelConfig.properties.decodeMethod.default, 'proxy');
    assert.equal(json.schema.request.properties.modelConfig.properties.emissionModel.default, 'gaussian-diagonal');
    assert.ok(Array.isArray(json.assumptions));
    assert.ok(Array.isArray(json.productDecisions));
  } finally {
    server.close();
  }
});
