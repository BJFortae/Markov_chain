const MIN_VARIANCE = 1e-4;
const MIN_PROBABILITY = 1e-12;

export function fitGaussianHmm({ observations, states, features, config = {} }) {
  const stateCount = states.length;
  const maxIterations = positiveInteger(config.maxIterations, 40);
  const tolerance = positiveNumber(config.tolerance, 1e-4);
  const forecastHorizon = positiveInteger(config.forecastHorizon, 5);
  const minObservations = Math.max(stateCount * 8, features.length * stateCount * 2, 20);

  if (observations.length < minObservations) {
    const error = new Error(`real HMM mode requires at least ${minObservations} observations`);
    error.statusCode = 400;
    throw error;
  }

  const rawMatrix = buildFeatureMatrix(observations, features);
  const scaler = fitScaler(rawMatrix);
  const matrix = rawMatrix.map((row) => row.map((value, index) => (value - scaler.mean[index]) / scaler.std[index]));
  let params = initializeParameters(matrix, stateCount);
  let previousLogLikelihood = Number.NEGATIVE_INFINITY;
  let iterations = 0;
  let converged = false;
  let fitted;

  for (iterations = 1; iterations <= maxIterations; iterations += 1) {
    fitted = expectation(matrix, params);
    params = maximization(matrix, fitted, stateCount);

    const improvement = fitted.logLikelihood - previousLogLikelihood;
    if (Number.isFinite(improvement) && improvement >= 0 && improvement < tolerance) {
      converged = true;
      break;
    }
    previousLogLikelihood = fitted.logLikelihood;
  }

  fitted = expectation(matrix, params);
  const decodedPath = viterbi(matrix, params).map((stateIndex) => states[stateIndex]);
  const currentVector = fitted.gamma.at(-1);
  const forecastVector = project(currentVector, params.transition, forecastHorizon);
  const calibrated = calibrateStates({ states, features, params, scaler, currentVector, forecastVector, decodedPath });

  return {
    currentProbabilities: calibrated.currentProbabilities,
    forecastDistribution: {
      steps: forecastHorizon,
      distribution: calibrated.forecastDistribution,
      mostLikelyState: calibrated.forecastMostLikelyState,
    },
    transitionMatrix: reorderMatrix(params.transition, calibrated.semanticToRawIndex).map((row) => row.map(round)),
    decodedPath: calibrated.decodedPath,
    latestDecodedState: calibrated.latestDecodedState,
    parameters: {
      features,
      scaler: {
        mean: toFeatureMap(features, scaler.mean),
        std: toFeatureMap(features, scaler.std),
      },
      emissions: states.map((state) => {
        const stateIndex = calibrated.semanticToRawIndex[state];
        return {
        state,
        rawStateIndex: stateIndex,
        mean: toFeatureMap(features, unscaleMean(params.mean[stateIndex], scaler)),
        variance: toFeatureMap(features, unscaleVariance(params.variance[stateIndex], scaler)),
        };
      }),
    },
    calibration: calibrated.calibration,
    diagnostics: {
      algorithm: 'baum-welch',
      iterations,
      converged,
      logLikelihood: round(fitted.logLikelihood),
      maxIterations,
      tolerance,
      observationCount: observations.length,
      featureCount: features.length,
    },
  };
}

function calibrateStates({ states, features, params, scaler, currentVector, forecastVector, decodedPath }) {
  const profiles = states.map((state, rawStateIndex) => {
    const mean = toFeatureMap(features, unscaleMean(params.mean[rawStateIndex], scaler));
    const riskScore = scoreRiskProfile(mean);
    return {
      rawStateIndex,
      defaultState: state,
      mean,
      riskScore,
    };
  });

  const semanticToRawIndex = assignSemanticStates(states, profiles);
  const rawToSemantic = Object.fromEntries(
    Object.entries(semanticToRawIndex).map(([semanticState, rawStateIndex]) => [rawStateIndex, semanticState]),
  );
  const reorderedCurrent = states.map((state) => currentVector[semanticToRawIndex[state]] ?? 0);
  const reorderedForecast = states.map((state) => forecastVector[semanticToRawIndex[state]] ?? 0);
  const calibratedPath = decodedPath.map((state) => {
    const rawStateIndex = states.indexOf(state);
    return rawToSemantic[rawStateIndex] ?? state;
  });

  return {
    semanticToRawIndex,
    currentProbabilities: toStateMap(states, reorderedCurrent),
    forecastDistribution: toStateMap(states, reorderedForecast),
    forecastMostLikelyState: states[argMax(reorderedForecast)],
    decodedPath: calibratedPath,
    latestDecodedState: calibratedPath.at(-1),
    calibration: {
      method: 'emission-risk-profile',
      semanticToRawState: semanticToRawIndex,
      profiles: profiles.map((profile) => ({
        rawStateIndex: profile.rawStateIndex,
        defaultState: profile.defaultState,
        assignedState: rawToSemantic[profile.rawStateIndex] ?? null,
        riskScore: round(profile.riskScore),
        mean: Object.fromEntries(Object.entries(profile.mean).map(([key, value]) => [key, round(value)])),
      })),
    },
  };
}

function scoreRiskProfile(mean) {
  const returnScore =
    Number(mean.return_20 ?? mean.momentum ?? mean.return_1 ?? mean.logReturn_1 ?? 0) +
    Number(mean.return_1 ?? mean.logReturn_1 ?? 0) * 0.5;
  const stressScore =
    Number(mean.rollingVolatility_20 ?? mean.realizedVolatility ?? mean.volatility ?? 0) +
    Math.max(0, Number(mean.volumeZScore_20 ?? mean.volumeImpulse ?? 0)) * 0.25 +
    Number(mean.liquidityStress ?? 0) +
    Number(mean.creditSpread ?? 0);
  return stressScore - returnScore;
}

function assignSemanticStates(states, profiles) {
  if (states.includes('risk_on') && states.includes('risk_off')) {
    const sorted = [...profiles].sort((left, right) => left.riskScore - right.riskScore);
    const mapping = {};
    mapping.risk_on = sorted[0].rawStateIndex;
    mapping.risk_off = sorted.at(-1).rawStateIndex;

    const used = new Set([mapping.risk_on, mapping.risk_off]);
    for (const state of states) {
      if (mapping[state] !== undefined) {
        continue;
      }
      const nextProfile = sorted.find((profile) => !used.has(profile.rawStateIndex));
      mapping[state] = nextProfile?.rawStateIndex ?? profiles[states.indexOf(state)]?.rawStateIndex ?? 0;
      used.add(mapping[state]);
    }
    return mapping;
  }

  return Object.fromEntries(states.map((state, index) => [state, index]));
}

function reorderMatrix(matrix, semanticToRawIndex) {
  const semanticStates = Object.keys(semanticToRawIndex);
  return semanticStates.map((fromState) =>
    semanticStates.map((toState) => matrix[semanticToRawIndex[fromState]][semanticToRawIndex[toState]]),
  );
}

function buildFeatureMatrix(observations, features) {
  return observations.map((observation, observationIndex) =>
    features.map((feature) => {
      const value = Number(observation.features[feature]);
      if (!Number.isFinite(value)) {
        const error = new Error(`observations[${observationIndex}].features.${feature} is required for real HMM mode`);
        error.statusCode = 400;
        throw error;
      }
      return value;
    }),
  );
}

function fitScaler(matrix) {
  const featureCount = matrix[0].length;
  const mean = Array(featureCount).fill(0);
  const std = Array(featureCount).fill(1);

  for (let featureIndex = 0; featureIndex < featureCount; featureIndex += 1) {
    const values = matrix.map((row) => row[featureIndex]);
    mean[featureIndex] = average(values);
    std[featureIndex] = Math.max(Math.sqrt(average(values.map((value) => (value - mean[featureIndex]) ** 2))), 1e-8);
  }

  return { mean, std };
}

function initializeParameters(matrix, stateCount) {
  const observationCount = matrix.length;
  const featureCount = matrix[0].length;
  const scores = matrix.map((row, index) => ({ index, score: average(row) })).sort((left, right) => right.score - left.score);
  const labels = Array(observationCount).fill(0);

  scores.forEach((item, rank) => {
    labels[item.index] = Math.min(stateCount - 1, Math.floor((rank / observationCount) * stateCount));
  });

  const start = Array(stateCount).fill(MIN_PROBABILITY);
  start[labels[0]] += 1;

  const transition = Array.from({ length: stateCount }, () => Array(stateCount).fill(1));
  for (let index = 0; index < labels.length - 1; index += 1) {
    transition[labels[index]][labels[index + 1]] += 1;
  }

  const mean = Array.from({ length: stateCount }, () => Array(featureCount).fill(0));
  const variance = Array.from({ length: stateCount }, () => Array(featureCount).fill(1));

  for (let stateIndex = 0; stateIndex < stateCount; stateIndex += 1) {
    const rows = matrix.filter((_, index) => labels[index] === stateIndex);
    for (let featureIndex = 0; featureIndex < featureCount; featureIndex += 1) {
      const values = rows.map((row) => row[featureIndex]);
      mean[stateIndex][featureIndex] = values.length ? average(values) : 0;
      variance[stateIndex][featureIndex] = Math.max(
        values.length ? average(values.map((value) => (value - mean[stateIndex][featureIndex]) ** 2)) : 1,
        MIN_VARIANCE,
      );
    }
  }

  return {
    start: normalize(start),
    transition: transition.map(normalize),
    mean,
    variance,
  };
}

function expectation(matrix, params) {
  const emissions = matrix.map((row) => params.mean.map((_, stateIndex) => gaussianProbability(row, params, stateIndex)));
  const { alpha, scales, logLikelihood } = forward(emissions, params);
  const beta = backward(emissions, params, scales);
  const gamma = alpha.map((row, timeIndex) => normalize(row.map((value, stateIndex) => value * beta[timeIndex][stateIndex])));
  const xi = [];

  for (let timeIndex = 0; timeIndex < matrix.length - 1; timeIndex += 1) {
    const rows = params.transition.map((transitionRow, fromState) =>
      transitionRow.map(
        (transitionProbability, toState) =>
          alpha[timeIndex][fromState] *
          transitionProbability *
          emissions[timeIndex + 1][toState] *
          beta[timeIndex + 1][toState],
      ),
    );
    const total = rows.flat().reduce((sum, value) => sum + value, 0);
    xi.push(rows.map((row) => row.map((value) => (total === 0 ? 0 : value / total))));
  }

  return { gamma, xi, logLikelihood };
}

function forward(emissions, params) {
  const alpha = [];
  const scales = [];

  alpha[0] = normalize(params.start.map((value, stateIndex) => value * emissions[0][stateIndex]));
  scales[0] = params.start.reduce((sum, value, stateIndex) => sum + value * emissions[0][stateIndex], 0);

  for (let timeIndex = 1; timeIndex < emissions.length; timeIndex += 1) {
    const row = params.start.map((_, toState) => {
      const transitionSum = alpha[timeIndex - 1].reduce(
        (sum, value, fromState) => sum + value * params.transition[fromState][toState],
        0,
      );
      return transitionSum * emissions[timeIndex][toState];
    });
    scales[timeIndex] = Math.max(row.reduce((sum, value) => sum + value, 0), MIN_PROBABILITY);
    alpha[timeIndex] = row.map((value) => value / scales[timeIndex]);
  }

  const logLikelihood = scales.reduce((sum, value) => sum + Math.log(Math.max(value, MIN_PROBABILITY)), 0);
  return { alpha, scales, logLikelihood };
}

function backward(emissions, params, scales) {
  const beta = Array.from({ length: emissions.length }, () => Array(params.start.length).fill(1));

  for (let timeIndex = emissions.length - 2; timeIndex >= 0; timeIndex -= 1) {
    for (let fromState = 0; fromState < params.start.length; fromState += 1) {
      beta[timeIndex][fromState] =
        params.transition[fromState].reduce(
          (sum, transitionProbability, toState) =>
            sum + transitionProbability * emissions[timeIndex + 1][toState] * beta[timeIndex + 1][toState],
          0,
        ) / Math.max(scales[timeIndex + 1], MIN_PROBABILITY);
    }
  }

  return beta;
}

function maximization(matrix, fitted, stateCount) {
  const featureCount = matrix[0].length;
  const start = normalize(fitted.gamma[0].map((value) => value + MIN_PROBABILITY));
  const transition = [];
  const mean = Array.from({ length: stateCount }, () => Array(featureCount).fill(0));
  const variance = Array.from({ length: stateCount }, () => Array(featureCount).fill(MIN_VARIANCE));

  for (let fromState = 0; fromState < stateCount; fromState += 1) {
    const row = Array(stateCount).fill(MIN_PROBABILITY);
    for (let toState = 0; toState < stateCount; toState += 1) {
      row[toState] += fitted.xi.reduce((sum, value) => sum + value[fromState][toState], 0);
    }
    transition[fromState] = normalize(row);
  }

  for (let stateIndex = 0; stateIndex < stateCount; stateIndex += 1) {
    const weightSum = Math.max(
      fitted.gamma.reduce((sum, value) => sum + value[stateIndex], 0),
      MIN_PROBABILITY,
    );
    for (let featureIndex = 0; featureIndex < featureCount; featureIndex += 1) {
      mean[stateIndex][featureIndex] =
        matrix.reduce((sum, row, rowIndex) => sum + fitted.gamma[rowIndex][stateIndex] * row[featureIndex], 0) /
        weightSum;
      variance[stateIndex][featureIndex] = Math.max(
        matrix.reduce(
          (sum, row, rowIndex) =>
            sum + fitted.gamma[rowIndex][stateIndex] * (row[featureIndex] - mean[stateIndex][featureIndex]) ** 2,
          0,
        ) / weightSum,
        MIN_VARIANCE,
      );
    }
  }

  return { start, transition, mean, variance };
}

function viterbi(matrix, params) {
  const stateCount = params.start.length;
  const delta = [];
  const psi = [];

  delta[0] = params.start.map((value, stateIndex) => Math.log(value) + gaussianLogDensity(matrix[0], params, stateIndex));
  psi[0] = Array(stateCount).fill(0);

  for (let timeIndex = 1; timeIndex < matrix.length; timeIndex += 1) {
    delta[timeIndex] = Array(stateCount).fill(0);
    psi[timeIndex] = Array(stateCount).fill(0);
    for (let toState = 0; toState < stateCount; toState += 1) {
      const candidates = delta[timeIndex - 1].map(
        (value, fromState) => value + Math.log(params.transition[fromState][toState]),
      );
      const bestState = argMax(candidates);
      delta[timeIndex][toState] = candidates[bestState] + gaussianLogDensity(matrix[timeIndex], params, toState);
      psi[timeIndex][toState] = bestState;
    }
  }

  const path = Array(matrix.length).fill(0);
  path[matrix.length - 1] = argMax(delta.at(-1));
  for (let timeIndex = matrix.length - 2; timeIndex >= 0; timeIndex -= 1) {
    path[timeIndex] = psi[timeIndex + 1][path[timeIndex + 1]];
  }
  return path;
}

function project(vector, transition, steps) {
  let result = [...vector];
  for (let step = 0; step < steps; step += 1) {
    result = transition[0].map((_, columnIndex) =>
      result.reduce((sum, value, rowIndex) => sum + value * transition[rowIndex][columnIndex], 0),
    );
  }
  return normalize(result);
}

function gaussianProbability(row, params, stateIndex) {
  return Math.max(Math.exp(gaussianLogDensity(row, params, stateIndex)), MIN_PROBABILITY);
}

function gaussianLogDensity(row, params, stateIndex) {
  return row.reduce((sum, value, featureIndex) => {
    const variance = Math.max(params.variance[stateIndex][featureIndex], MIN_VARIANCE);
    const diff = value - params.mean[stateIndex][featureIndex];
    return sum - 0.5 * (Math.log(2 * Math.PI * variance) + (diff * diff) / variance);
  }, 0);
}

function unscaleMean(mean, scaler) {
  return mean.map((value, index) => value * scaler.std[index] + scaler.mean[index]);
}

function unscaleVariance(variance, scaler) {
  return variance.map((value, index) => value * scaler.std[index] ** 2);
}

function toStateMap(states, values) {
  return Object.fromEntries(states.map((state, index) => [state, round(values[index] ?? 0)]));
}

function toFeatureMap(features, values) {
  return Object.fromEntries(features.map((feature, index) => [feature, round(values[index] ?? 0)]));
}

function normalize(values) {
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total === 0) {
    return values.map(() => 1 / values.length);
  }
  return values.map((value) => value / total);
}

function average(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function positiveInteger(value, fallback) {
  const numeric = Number(value);
  return Number.isInteger(numeric) && numeric > 0 ? numeric : fallback;
}

function positiveNumber(value, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : fallback;
}

function argMax(values) {
  return values.reduce(
    (best, value, index) => (value > best.value ? { value, index } : best),
    { value: Number.NEGATIVE_INFINITY, index: 0 },
  ).index;
}

function round(value) {
  return Number.isFinite(value) ? Number(value.toFixed(8)) : 0;
}
