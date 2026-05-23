import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { buildApp } from '../lib/app.js';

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
    assert.ok(Array.isArray(json.productDecisions));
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
    assert.ok(Array.isArray(json.assumptions));
    assert.ok(Array.isArray(json.productDecisions));
  } finally {
    server.close();
  }
});
