import { argMax, matrixPower, normalizeRow, stationaryDistribution, vectorMatrixMultiply } from '../math.js';

const DEFAULT_CONFIG = {
  lookbackPeriod: 20,
  bullThreshold: 0.02,
  bearThreshold: -0.02,
  forecastSteps: 5,
  smoothingAlpha: 0,
  emptyRowFallback: 'self',
  states: ['bull', 'bear', 'sideways'],
};

const EMPTY_ROW_FALLBACKS = new Set(['self', 'uniform']);

export function createObservableMarkovService(config = DEFAULT_CONFIG) {
  return {
    getAssumptions() {
      return [
        'Uses observable regimes derived from percentage returns only.',
        'Assumes first-order Markov behavior and time-homogeneous transition probabilities within the sample window.',
        'Uses fixed bull/bear thresholds unless the caller overrides them.',
        'Applies explicit fallback behavior when a state has no observed outgoing transitions so transition rows remain stochastic.',
        'Optional Laplace smoothing can be enabled with config.smoothingAlpha.',
        'Treats closing prices as pre-cleaned and chronologically ordered.',
      ];
    },

    analyze(payload = {}) {
      const merged = normalizeConfig({ ...config, ...payload.config });
      validateConfig(merged);
      const prices = payload.prices;

      if (!Array.isArray(prices) || prices.length < merged.lookbackPeriod + 2) {
        const error = new Error(`prices must contain at least ${merged.lookbackPeriod + 2} numeric observations`);
        error.statusCode = 400;
        throw error;
      }

      const numericPrices = prices.map((value) => Number(value));
      if (numericPrices.some((value) => !Number.isFinite(value) || value <= 0)) {
        const error = new Error('prices must contain only finite positive numbers');
        error.statusCode = 400;
        throw error;
      }

      const classified = classifySeries(numericPrices, merged);
      const transitionCounts = buildTransitionCounts(classified.states, merged.states.length);
      const transitionResult = buildTransitionMatrix(transitionCounts, merged);
      const transitionMatrix = transitionResult.matrix;
      const currentStateIndex = classified.states[classified.states.length - 1];
      const currentDistribution = oneHot(currentStateIndex, merged.states.length);
      const oneStepForecast = vectorMatrixMultiply(currentDistribution, transitionMatrix);
      const multiStepMatrix = matrixPower(transitionMatrix, merged.forecastSteps);
      const multiStepForecast = vectorMatrixMultiply(currentDistribution, multiStepMatrix);
      const stationary = stationaryDistribution(transitionMatrix);

      return {
        model: 'observable-markov-chain',
        config: merged,
        sampleSize: numericPrices.length,
        derivedObservations: classified.observations,
        currentState: merged.states[currentStateIndex],
        transitionCounts,
        transitionMatrix,
        transitionDiagnostics: transitionResult.diagnostics,
        oneStepForecast: toStateMap(merged.states, oneStepForecast),
        multiStepForecast: {
          steps: merged.forecastSteps,
          distribution: toStateMap(merged.states, multiStepForecast),
          mostLikelyState: merged.states[argMax(multiStepForecast)],
        },
        stationaryDistribution: toStateMap(merged.states, stationary),
        warnings: transitionResult.warnings,
        assumptions: this.getAssumptions(),
      };
    },
  };
}

function normalizeConfig(config) {
  return {
    ...config,
    lookbackPeriod: toPositiveInteger(config.lookbackPeriod, DEFAULT_CONFIG.lookbackPeriod),
    forecastSteps: toPositiveInteger(config.forecastSteps, DEFAULT_CONFIG.forecastSteps),
    bullThreshold: toFiniteNumber(config.bullThreshold, DEFAULT_CONFIG.bullThreshold),
    bearThreshold: toFiniteNumber(config.bearThreshold, DEFAULT_CONFIG.bearThreshold),
    smoothingAlpha: toNonNegativeNumber(config.smoothingAlpha, DEFAULT_CONFIG.smoothingAlpha),
    emptyRowFallback: EMPTY_ROW_FALLBACKS.has(config.emptyRowFallback) ? config.emptyRowFallback : DEFAULT_CONFIG.emptyRowFallback,
    states: Array.isArray(config.states) ? config.states.map((state) => String(state)) : DEFAULT_CONFIG.states,
  };
}

function validateConfig(config) {
  if (config.states.length !== 3) {
    const error = new Error('observable states must contain exactly 3 labels for bull, bear, and sideways regimes');
    error.statusCode = 400;
    throw error;
  }

  if (config.bullThreshold <= config.bearThreshold) {
    const error = new Error('bullThreshold must be greater than bearThreshold');
    error.statusCode = 400;
    throw error;
  }
}

function toPositiveInteger(value, fallback) {
  const numericValue = Number(value);
  return Number.isInteger(numericValue) && numericValue > 0 ? numericValue : fallback;
}

function toFiniteNumber(value, fallback) {
  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? numericValue : fallback;
}

function toNonNegativeNumber(value, fallback) {
  const numericValue = Number(value);
  return Number.isFinite(numericValue) && numericValue >= 0 ? numericValue : fallback;
}

function classifySeries(prices, config) {
  const observations = [];
  const states = [];

  for (let index = config.lookbackPeriod; index < prices.length; index += 1) {
    const priorPrice = prices[index - config.lookbackPeriod];
    const currentPrice = prices[index];
    const returnValue = currentPrice / priorPrice - 1;
    const state = classifyReturn(returnValue, config);

    observations.push({
      index,
      price: currentPrice,
      lookbackReturn: returnValue,
      state: config.states[state],
    });
    states.push(state);
  }

  return { observations, states };
}

function classifyReturn(returnValue, config) {
  if (returnValue >= config.bullThreshold) {
    return 0;
  }
  if (returnValue <= config.bearThreshold) {
    return 1;
  }
  return 2;
}

function buildTransitionCounts(states, stateCount) {
  const counts = Array.from({ length: stateCount }, () => Array(stateCount).fill(0));
  for (let index = 0; index < states.length - 1; index += 1) {
    counts[states[index]][states[index + 1]] += 1;
  }
  return counts;
}

function buildTransitionMatrix(transitionCounts, config) {
  const warnings = [];
  const matrix = [];
  const diagnostics = {
    smoothingAlpha: config.smoothingAlpha,
    emptyRowFallback: config.emptyRowFallback,
    rows: [],
  };

  for (let rowIndex = 0; rowIndex < transitionCounts.length; rowIndex += 1) {
    const rawCounts = transitionCounts[rowIndex];
    const rawTotal = rawCounts.reduce((sum, value) => sum + value, 0);
    let adjustedCounts = rawCounts;
    let fallbackApplied = null;

    if (rawTotal === 0) {
      fallbackApplied = config.emptyRowFallback;
      adjustedCounts =
        config.emptyRowFallback === 'uniform'
          ? rawCounts.map(() => 1)
          : rawCounts.map((_, columnIndex) => (columnIndex === rowIndex ? 1 : 0));
      warnings.push(
        `No outgoing transitions observed for state "${config.states[rowIndex]}"; applied ${config.emptyRowFallback} fallback.`,
      );
    } else if (config.smoothingAlpha > 0) {
      adjustedCounts = rawCounts.map((value) => value + config.smoothingAlpha);
    }

    const row = normalizeRow(adjustedCounts);
    const rowSum = row.reduce((sum, value) => sum + value, 0);
    matrix.push(row);
    diagnostics.rows.push({
      state: config.states[rowIndex],
      observedTransitions: rawTotal,
      fallbackApplied,
      rowSum: round(rowSum),
    });
  }

  return { matrix, diagnostics, warnings };
}

function oneHot(activeIndex, size) {
  return Array.from({ length: size }, (_, index) => (index === activeIndex ? 1 : 0));
}

function toStateMap(states, values) {
  return Object.fromEntries(states.map((state, index) => [state, round(values[index])]));
}

function round(value) {
  return Number(value.toFixed(6));
}
