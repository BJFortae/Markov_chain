import { fitGaussianHmm } from './gaussianHmm.js';

const DEFAULT_STUBBED_SERVICES = [
  'Historical market data provider (Polygon, Alpaca, Binance, etc.)',
  'Feature store / warehouse for macro and cross-asset emissions',
  'Model registry for trained HMM parameters',
  'Persistent database for jobs, user portfolios, and audit logs',
  'Background training/inference worker for model fitting and backfills',
];

const DEFAULT_STATES = ['risk_on', 'risk_off', 'transition'];
const DEFAULT_FEATURES = [
  'momentum',
  'realizedVolatility',
  'creditSpread',
  'liquidityStress',
  'termStructureSlope',
  'volumeImpulse',
];

export function createHiddenRegimeService() {
  return {
    getStubbedServices() {
      return DEFAULT_STUBBED_SERVICES;
    },

    getAssumptions() {
      return [
        'v2 can run a real diagonal-Gaussian HMM when modelConfig.inferenceMode is hmm and enough observations are supplied.',
        'Callers are responsible for feature engineering, normalization, and chronological ordering before request submission.',
        'Regime names default to risk_on/risk_off/transition to keep the response stable without domain-specific requirements.',
        'Proxy mode remains available for short samples and integration testing.',
      ];
    },

    getProductDecisions() {
      return [
        'Chose a contract-first v2 API instead of pretending hidden-state inference exists.',
        'Standardized on observation sequences + optional modelConfig so a future HMM, HSMM, or neural state-space model can reuse the shape.',
        'Returned explicit stub metadata in every response to prevent consumers from mistaking placeholders for research-grade probabilities.',
        'Kept the service stateless and synchronous because no job queue or persistence requirements were provided.',
      ];
    },

    getSchema() {
      return {
        version: '2.0',
        endpoint: '/api/v2/hidden-regime/analyze',
        request: {
          type: 'object',
          required: ['observations'],
          properties: {
            observations: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'object',
                required: ['timestamp', 'features'],
                properties: {
                  timestamp: { type: 'string', format: 'date-time' },
                  features: {
                    type: 'object',
                    additionalProperties: { type: 'number' },
                    description: 'Emission-style feature vector keyed by feature name.',
                  },
                  metadata: {
                    type: 'object',
                    additionalProperties: true,
                  },
                },
              },
            },
            states: {
              type: 'array',
              items: { type: 'string' },
              default: DEFAULT_STATES,
            },
            modelConfig: {
              type: 'object',
              properties: {
                forecastHorizon: { type: 'integer', minimum: 1, default: 5 },
                smoothingWindow: { type: 'integer', minimum: 1, default: 3 },
                decodeMethod: {
                  type: 'string',
                  enum: ['proxy', 'viterbi'],
                  default: 'proxy',
                  description: 'viterbi is schema-reserved only and is not implemented yet.',
                },
                emissionModel: {
                  type: 'string',
                  enum: ['gaussian-diagonal', 'categorical', 'neural-emission'],
                  default: 'gaussian-diagonal',
                },
                initializationCount: { type: 'integer', minimum: 1, default: 1 },
                inferenceMode: {
                  type: 'string',
                  enum: ['proxy', 'hmm'],
                  default: 'proxy',
                },
                maxIterations: { type: 'integer', minimum: 1, default: 40 },
                tolerance: { type: 'number', minimum: 0, default: 0.0001 },
                expectedFeatures: {
                  type: 'array',
                  items: { type: 'string' },
                  default: DEFAULT_FEATURES,
                },
              },
            },
          },
        },
        responseHighlights: [
          'currentRegimeProbabilities',
          'posteriorStateProbabilities',
          'forecastDistribution',
          'transitionMatrixProxy',
          'hmmContract',
          'featureCoverage',
          'assumptions',
          'productDecisions',
          'stubbedServices',
        ],
      };
    },

    analyze(payload = {}) {
      if (payload.observations) {
        return analyzeV2.call(this, payload);
      }

      return analyzeLegacyV1.call(this, payload);
    },
  };
}

function analyzeV2(payload) {
  const observations = validateObservations(payload.observations);
  const states = normalizeStates(payload.states);
  const modelConfig = normalizeModelConfig(payload.modelConfig);

  if (modelConfig.inferenceMode === 'hmm') {
    return analyzeV2Hmm.call(this, observations, states, modelConfig);
  }

  const latestObservation = observations.at(-1);
  const featureCoverage = summarizeFeatureCoverage(observations, modelConfig.expectedFeatures);
  const score = scoreFeatureVector(latestObservation.features);
  const currentProbabilities = deriveProbabilities(score, states);
  const transitionMatrixProxy = buildTransitionMatrixProxy(score, states.length, modelConfig.smoothingWindow);
  const forecastDistribution = projectDistribution(
    currentProbabilities,
    transitionMatrixProxy,
    states,
    modelConfig.forecastHorizon,
  );

  return {
    model: 'hidden-regime-v2-proxy',
    version: '2.0',
    status: 'contract-first-stub-with-deterministic-proxy',
    message:
      'v2 validates a richer hidden-regime request/response contract, but it still uses deterministic proxy logic instead of Baum-Welch, Viterbi, or neural latent-state inference.',
    inputSummary: {
      observationCount: observations.length,
      states,
      forecastHorizon: modelConfig.forecastHorizon,
      latestTimestamp: latestObservation.timestamp,
      expectedFeatures: modelConfig.expectedFeatures,
    },
    featureCoverage,
    currentRegimeProbabilities: currentProbabilities,
    posteriorStateProbabilities: currentProbabilities,
    filteredStateProbabilities: currentProbabilities,
    forecastDistribution,
    transitionMatrixProxy,
    hmmContract: buildHmmContract(observations, states, modelConfig),
    recommendedObservables: [
      'multi-horizon returns and momentum buckets',
      'realized/implied volatility spreads and vol-of-vol',
      'credit, funding, and basis spreads',
      'liquidity/volume/open-interest shock indicators',
      'macro and cross-asset sentiment factors',
    ],
    schema: this.getSchema(),
    assumptions: this.getAssumptions(),
    productDecisions: this.getProductDecisions(),
    stubbedServices: this.getStubbedServices(),
  };
}

function analyzeV2Hmm(observations, states, modelConfig) {
  const hmm = fitGaussianHmm({
    observations,
    states,
    features: modelConfig.expectedFeatures,
    config: modelConfig,
  });
  const latestObservation = observations.at(-1);
  const featureCoverage = summarizeFeatureCoverage(observations, modelConfig.expectedFeatures);

  return {
    model: 'hidden-regime-v2-gaussian-hmm',
    version: '2.0',
    status: 'trained-diagonal-gaussian-hmm',
    message:
      'v2 fitted a diagonal-Gaussian Hidden Markov Model with Baum-Welch and decoded the most likely state path with Viterbi.',
    inputSummary: {
      observationCount: observations.length,
      states,
      forecastHorizon: modelConfig.forecastHorizon,
      latestTimestamp: latestObservation.timestamp,
      expectedFeatures: modelConfig.expectedFeatures,
    },
    featureCoverage,
    currentRegimeProbabilities: hmm.currentProbabilities,
    posteriorStateProbabilities: hmm.currentProbabilities,
    filteredStateProbabilities: hmm.currentProbabilities,
    forecastDistribution: hmm.forecastDistribution,
    transitionMatrix: hmm.transitionMatrix,
    transitionMatrixProxy: hmm.transitionMatrix,
    decodedPath: hmm.decodedPath,
    latestDecodedState: hmm.latestDecodedState,
    hmmContract: buildHmmContract(observations, states, modelConfig, hmm),
    modelParameters: hmm.parameters,
    calibration: hmm.calibration,
    diagnostics: hmm.diagnostics,
    recommendedObservables: [
      'multi-horizon returns and momentum buckets',
      'realized/implied volatility spreads and vol-of-vol',
      'credit, funding, and basis spreads',
      'liquidity/volume/open-interest shock indicators',
      'macro and cross-asset sentiment factors',
    ],
    schema: this.getSchema(),
    assumptions: this.getAssumptions(),
    productDecisions: this.getProductDecisions(),
    stubbedServices: this.getStubbedServices().filter((service) => !service.includes('Model registry')),
  };
}

function analyzeLegacyV1(payload) {
  const emissions = Array.isArray(payload.emissions) ? payload.emissions : [];
  const states = normalizeStates(payload.states);

  const latest = emissions.at(-1) || {};
  const score = scoreLegacyEmission(latest);
  const probabilities = deriveProbabilities(score, states);

  return {
    model: 'hidden-regime-proxy',
    version: '1.x-compat',
    status: 'stubbed-service-with-deterministic-proxy',
    message:
      'This endpoint preserves the legacy hidden-regime contract while exposing a migration path to /api/v2/hidden-regime/analyze.',
    inputSummary: {
      emissionCount: emissions.length,
      latestEmissionKeys: Object.keys(latest),
      migrationTarget: '/api/v2/hidden-regime/analyze',
    },
    currentRegimeProbabilities: probabilities,
    nextStepForecast: probabilities,
    recommendedObservables: [
      'returns across multiple horizons',
      'realized volatility and volatility term structure',
      'credit spreads / funding spreads',
      'volume, open interest, and liquidity stress signals',
      'cross-asset risk sentiment features',
    ],
    stubbedServices: this.getStubbedServices(),
    explicitAssumptions: this.getAssumptions(),
    productDecisions: this.getProductDecisions(),
  };
}

function validateObservations(observations) {
  if (!Array.isArray(observations) || observations.length === 0) {
    const error = new Error('observations must be a non-empty array');
    error.statusCode = 400;
    throw error;
  }

  return observations.map((observation, index) => {
    if (!observation || typeof observation !== 'object') {
      const error = new Error(`observations[${index}] must be an object`);
      error.statusCode = 400;
      throw error;
    }

    const { timestamp, features } = observation;
    if (typeof timestamp !== 'string' || Number.isNaN(Date.parse(timestamp))) {
      const error = new Error(`observations[${index}].timestamp must be an ISO-8601 string`);
      error.statusCode = 400;
      throw error;
    }

    if (!features || typeof features !== 'object' || Array.isArray(features)) {
      const error = new Error(`observations[${index}].features must be an object of numeric values`);
      error.statusCode = 400;
      throw error;
    }

    const normalizedFeatures = Object.fromEntries(
      Object.entries(features).map(([key, value]) => {
        const numericValue = Number(value);
        if (!Number.isFinite(numericValue)) {
          const error = new Error(`observations[${index}].features.${key} must be numeric`);
          error.statusCode = 400;
          throw error;
        }
        return [key, numericValue];
      }),
    );

    return {
      timestamp,
      features: normalizedFeatures,
      metadata: observation.metadata && typeof observation.metadata === 'object' ? observation.metadata : {},
    };
  });
}

function normalizeStates(states) {
  const values = Array.isArray(states) ? states.filter(Boolean).map((state) => String(state)) : [];
  if (values.length === 1) {
    const error = new Error('states must contain at least 2 labels');
    error.statusCode = 400;
    throw error;
  }
  return values.length > 0 ? values : DEFAULT_STATES;
}

function normalizeModelConfig(modelConfig = {}) {
  return {
    forecastHorizon: toPositiveInteger(modelConfig.forecastHorizon, 5),
    smoothingWindow: toPositiveInteger(modelConfig.smoothingWindow, 3),
    decodeMethod: ['proxy', 'viterbi'].includes(modelConfig.decodeMethod) ? modelConfig.decodeMethod : 'proxy',
    emissionModel: ['gaussian-diagonal', 'categorical', 'neural-emission'].includes(modelConfig.emissionModel)
      ? modelConfig.emissionModel
      : 'gaussian-diagonal',
    initializationCount: toPositiveInteger(modelConfig.initializationCount, 1),
    inferenceMode: ['proxy', 'hmm'].includes(modelConfig.inferenceMode) ? modelConfig.inferenceMode : 'proxy',
    maxIterations: toPositiveInteger(modelConfig.maxIterations, 40),
    tolerance: toPositiveNumber(modelConfig.tolerance, 0.0001),
    expectedFeatures:
      Array.isArray(modelConfig.expectedFeatures) && modelConfig.expectedFeatures.length > 0
        ? modelConfig.expectedFeatures.map((feature) => String(feature))
        : DEFAULT_FEATURES,
  };
}

function toPositiveInteger(value, fallback) {
  const numericValue = Number(value);
  return Number.isInteger(numericValue) && numericValue > 0 ? numericValue : fallback;
}

function toPositiveNumber(value, fallback) {
  const numericValue = Number(value);
  return Number.isFinite(numericValue) && numericValue > 0 ? numericValue : fallback;
}

function summarizeFeatureCoverage(observations, expectedFeatures) {
  const latestFeatures = observations.at(-1)?.features ?? {};
  const presentFeatures = Object.keys(latestFeatures);
  const missingExpectedFeatures = expectedFeatures.filter((feature) => !(feature in latestFeatures));

  return {
    expectedFeatureCount: expectedFeatures.length,
    latestFeatureCount: presentFeatures.length,
    latestFeatureKeys: presentFeatures,
    missingExpectedFeatures,
    coverageRatio: round(
      expectedFeatures.length === 0
        ? 1
        : (expectedFeatures.length - missingExpectedFeatures.length) / expectedFeatures.length,
    ),
  };
}

function scoreFeatureVector(features) {
  const momentum = Number(features.momentum ?? features.return_20d ?? 0);
  const realizedVolatility = Number(features.realizedVolatility ?? features.volatility ?? 0);
  const creditSpread = Number(features.creditSpread ?? 0);
  const liquidityStress = Number(features.liquidityStress ?? 0);
  const termStructureSlope = Number(features.termStructureSlope ?? 0);
  const volumeImpulse = Number(features.volumeImpulse ?? 0);

  return (
    momentum * 1.4 +
    termStructureSlope * 0.4 +
    volumeImpulse * 0.2 -
    realizedVolatility * 1.1 -
    creditSpread * 0.9 -
    liquidityStress * 0.8
  );
}

function scoreLegacyEmission(emission) {
  const momentum = Number(emission.momentum ?? 0);
  const volatility = Number(emission.volatility ?? 0);
  const credit = Number(emission.creditSpread ?? 0);
  const liquidity = Number(emission.liquidityStress ?? 0);

  return momentum - volatility - credit - liquidity;
}

function deriveProbabilities(score, states) {
  if (states.length !== 3) {
    return deriveDynamicProbabilities(score, states);
  }

  let weights;
  if (score > 0.65) {
    weights = [0.74, 0.09, 0.17];
  } else if (score < -0.65) {
    weights = [0.11, 0.72, 0.17];
  } else {
    weights = [0.31, 0.26, 0.43];
  }

  return Object.fromEntries(states.map((state, index) => [state, round(weights[index] ?? 0)]));
}

function deriveDynamicProbabilities(score, states) {
  const neutralWeight = 1;
  const weights = states.map((_, index) => {
    if (index === 0) {
      return Math.exp(Math.max(-2, Math.min(2, score)));
    }
    if (index === 1) {
      return Math.exp(Math.max(-2, Math.min(2, -score)));
    }
    return neutralWeight;
  });
  return toProbabilityMap(states, weights);
}

function buildTransitionMatrixProxy(score, stateCount, smoothingWindow) {
  if (stateCount !== 3) {
    return buildDynamicTransitionMatrixProxy(score, stateCount, smoothingWindow);
  }

  const stableBias = Math.min(0.9, 0.55 + smoothingWindow * 0.04);
  const directionalBias = Math.max(-0.18, Math.min(0.18, score * 0.08));

  const rows = [
    [stableBias + directionalBias, 0.08, 1 - (stableBias + directionalBias) - 0.08],
    [0.08, stableBias - directionalBias, 1 - 0.08 - (stableBias - directionalBias)],
    [0.26, 0.22, 0.52],
  ];

  return rows.slice(0, stateCount).map((row) =>
    row.slice(0, stateCount).map((value) => round(Math.max(0, Math.min(1, value)))),
  );
}

function buildDynamicTransitionMatrixProxy(score, stateCount, smoothingWindow) {
  const stayProbability = Math.min(0.9, 0.5 + smoothingWindow * 0.04);
  const directionalBias = Math.max(-0.12, Math.min(0.12, score * 0.05));

  return Array.from({ length: stateCount }, (_, rowIndex) => {
    const row = Array(stateCount).fill((1 - stayProbability) / Math.max(1, stateCount - 1));
    row[rowIndex] = stayProbability;

    if (stateCount > 1) {
      row[0] += directionalBias;
      row[1] -= directionalBias;
    }

    return normalizeWeights(row.map((value) => Math.max(0.000001, value))).map(round);
  });
}

function projectDistribution(currentProbabilities, transitionMatrix, states, steps) {
  let vector = states.map((state) => currentProbabilities[state] ?? 0);

  for (let step = 0; step < steps; step += 1) {
    vector = transitionMatrix[0].map((_, columnIndex) =>
      vector.reduce((sum, value, rowIndex) => sum + value * (transitionMatrix[rowIndex]?.[columnIndex] ?? 0), 0),
    );
  }

  const distribution = Object.fromEntries(states.map((state, index) => [state, round(vector[index] ?? 0)]));
  const mostLikelyState = Object.entries(distribution).sort((left, right) => right[1] - left[1])[0]?.[0] ?? states[0];

  return {
    steps,
    distribution,
    mostLikelyState,
  };
}

function buildHmmContract(observations, states, modelConfig, fittedHmm = null) {
  const isRealHmm = Boolean(fittedHmm);
  return {
    status: isRealHmm ? 'trained' : 'schema-ready-not-trained',
    stateCount: states.length,
    observationCount: observations.length,
    featureCount: Object.keys(observations.at(-1)?.features ?? {}).length,
    emissionModel: {
      family: modelConfig.emissionModel,
      status: isRealHmm ? 'estimated' : 'placeholder-not-estimated',
      parametersEstimated: isRealHmm,
    },
    transitionModel: {
      status: isRealHmm ? 'estimated' : 'proxy-not-estimated',
      rowStochastic: true,
    },
    training: {
      algorithm: 'baum-welch',
      implemented: isRealHmm,
      convergenceStatus: fittedHmm?.diagnostics.converged ? 'converged' : isRealHmm ? 'max-iterations-or-tolerance-stop' : 'not-run',
      initializationCount: modelConfig.initializationCount,
      logLikelihood: fittedHmm?.diagnostics.logLikelihood ?? null,
    },
    decoding: {
      requestedMethod: modelConfig.decodeMethod,
      implemented: isRealHmm ? true : modelConfig.decodeMethod === 'proxy',
      viterbiImplemented: isRealHmm,
      decodedPath: fittedHmm ? fittedHmm.decodedPath : null,
    },
  };
}

function toProbabilityMap(states, weights) {
  const normalized = normalizeWeights(weights);
  return Object.fromEntries(states.map((state, index) => [state, round(normalized[index] ?? 0)]));
}

function normalizeWeights(weights) {
  const total = weights.reduce((sum, value) => sum + value, 0);
  if (total === 0) {
    return weights.map(() => 1 / weights.length);
  }
  return weights.map((value) => value / total);
}

function round(value) {
  return Number(value.toFixed(6));
}
