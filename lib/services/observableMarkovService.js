import { argMax, matrixPower, normalizeRow, stationaryDistribution, vectorMatrixMultiply } from '../math.js';

const DEFAULT_CONFIG = {
  lookbackPeriod: 20,
  bullThreshold: 0.02,
  bearThreshold: -0.02,
  forecastSteps: 5,
  states: ['bull', 'bear', 'sideways'],
};

export function createObservableMarkovService(config = DEFAULT_CONFIG) {
  return {
    getAssumptions() {
      return [
        'Uses observable regimes derived from percentage returns only.',
        'Assumes first-order Markov behavior and time-homogeneous transition probabilities within the sample window.',
        'Uses fixed bull/bear thresholds unless the caller overrides them.',
        'Treats closing prices as pre-cleaned and chronologically ordered.',
      ];
    },

    analyze(payload = {}) {
      const merged = { ...config, ...payload.config };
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
      const transitionMatrix = transitionCounts.map((row) => normalizeRow(row));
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
        oneStepForecast: toStateMap(merged.states, oneStepForecast),
        multiStepForecast: {
          steps: merged.forecastSteps,
          distribution: toStateMap(merged.states, multiStepForecast),
          mostLikelyState: merged.states[argMax(multiStepForecast)],
        },
        stationaryDistribution: toStateMap(merged.states, stationary),
        assumptions: this.getAssumptions(),
      };
    },
  };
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

function oneHot(activeIndex, size) {
  return Array.from({ length: size }, (_, index) => (index === activeIndex ? 1 : 0));
}

function toStateMap(states, values) {
  return Object.fromEntries(states.map((state, index) => [state, round(values[index])]));
}

function round(value) {
  return Number(value.toFixed(6));
}
