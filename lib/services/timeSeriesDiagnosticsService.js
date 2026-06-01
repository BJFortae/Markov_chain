const DEFAULT_CONFIG = {
  rollingWindow: 5,
  autocorrelationLags: [1, 5, 20],
  includeSeries: false,
};

export function createTimeSeriesDiagnosticsService(config = DEFAULT_CONFIG) {
  return {
    getAssumptions() {
      return [
        'Diagnostics are dependency-light summaries, not full econometric tests.',
        'Prices are transformed into simple returns and log returns before summary statistics are computed.',
        'Dedicated ADF, ARIMA, and GARCH services provide lightweight model estimates separately from these summaries.',
        'Callers provide already-cleaned, chronologically ordered prices and optional volume observations.',
      ];
    },

    diagnose(payload = {}) {
      const merged = normalizeConfig({ ...config, ...payload.config });
      const prices = validatePositiveNumberArray(payload.prices, 'prices', merged.rollingWindow + 2);
      const volumes =
        payload.volume === undefined ? null : validateNonNegativeNumberArray(payload.volume, 'volume', prices.length);

      const simpleReturns = computeSimpleReturns(prices);
      const logReturns = computeLogReturns(prices);
      const rollingVolatility = rollingStandardDeviation(logReturns, merged.rollingWindow);
      const volatilityRatio = computeVolatilityRatio(logReturns, merged.rollingWindow);
      const volumeZScore = volumes ? rollingZScore(volumes, merged.rollingWindow) : null;
      const autocorrelation = summarizeAutocorrelation(logReturns, merged.autocorrelationLags);
      const warnings = buildWarnings(prices, logReturns, rollingVolatility, volumes);

      const result = {
        model: 'time-series-diagnostics',
        status: 'diagnostics-only-no-adf-arima-or-garch-fit',
        config: merged,
        inputSummary: {
          priceCount: prices.length,
          returnCount: logReturns.length,
          hasVolume: Boolean(volumes),
        },
        transformations: {
          simpleReturns: summarizeSeries(simpleReturns),
          logReturns: summarizeSeries(logReturns),
          rollingVolatility: summarizeSeries(rollingVolatility),
          volatilityRatio: summarizeSeries(volatilityRatio),
          volumeZScore: volumeZScore ? summarizeSeries(volumeZScore) : null,
        },
        autocorrelation,
        stationarityDiagnostics: {
          status: 'proxy-only',
          adfImplemented: false,
          guidance:
            'Use log returns or other normalized features for modeling. Call /api/v1/adf/test for the lightweight stationarity test.',
        },
        volatilityDiagnostics: {
          clusteringProxy: summarizeVolatilityClustering(logReturns),
          garchImplemented: false,
          guidance:
            'Rolling volatility and squared-return autocorrelation are lightweight proxies. Call /api/v1/garch/forecast for volatility forecasts.',
        },
        recommendedFeaturesForHiddenRegime: [
          'return_1',
          'logReturn_1',
          `rollingVolatility_${merged.rollingWindow}`,
          `volatilityRatio_${merged.rollingWindow}_${merged.rollingWindow * 4}`,
          volumes ? `volumeZScore_${merged.rollingWindow}` : null,
        ].filter(Boolean),
        warnings,
        assumptions: this.getAssumptions(),
      };

      if (merged.includeSeries) {
        result.derivedSeries = {
          simpleReturns: simpleReturns.map(round),
          logReturns: logReturns.map(round),
          rollingVolatility: rollingVolatility.map(roundNullable),
          volatilityRatio: volatilityRatio.map(roundNullable),
          volumeZScore: volumeZScore ? volumeZScore.map(roundNullable) : null,
        };
      }

      return result;
    },

    forecastContract(payload = {}) {
      const merged = normalizeForecastConfig(payload.config);
      const prices = validatePositiveNumberArray(payload.prices, 'prices', Math.max(merged.trainingWindow + 1, 8));
      const logReturns = computeLogReturns(prices);

      return {
        model: 'time-series-forecast-contract',
        status: 'planned-contract-no-arima-or-garch-fit',
        config: merged,
        inputSummary: {
          priceCount: prices.length,
          returnCount: logReturns.length,
          target: merged.target,
          requestedModels: merged.requestedModels,
        },
        dataReadiness: {
          usesReturnsInsteadOfPrices: true,
          minimumTrainingWindowMet: prices.length >= merged.trainingWindow + 1,
          hasEnoughObservationsForWalkForward: prices.length >= merged.trainingWindow + merged.forecastHorizon + 1,
        },
        plannedModels: buildPlannedModels(merged),
        validationPlan: {
          method: 'walk-forward',
          trainingWindow: merged.trainingWindow,
          forecastHorizon: merged.forecastHorizon,
          leakageControls: [
            'fit transformations on each training window only',
            'forecast only observations after the training window',
            'never fit ARIMA/GARCH on the full sample before backtest scoring',
          ],
        },
        warnings: [
          'This endpoint is a research contract only; it does not fit ARIMA or GARCH models.',
          'Use the diagnostics endpoint first to inspect returns, volatility, and autocorrelation before enabling model fitting.',
        ],
        assumptions: this.getAssumptions(),
      };
    },
  };
}

function normalizeConfig(config) {
  return {
    rollingWindow: toPositiveInteger(config.rollingWindow, DEFAULT_CONFIG.rollingWindow),
    autocorrelationLags:
      Array.isArray(config.autocorrelationLags) && config.autocorrelationLags.length > 0
        ? config.autocorrelationLags.map((lag) => toPositiveInteger(lag, 1))
        : DEFAULT_CONFIG.autocorrelationLags,
    includeSeries: Boolean(config.includeSeries),
  };
}

function normalizeForecastConfig(config = {}) {
  const requestedModels =
    Array.isArray(config.requestedModels) && config.requestedModels.length > 0
      ? config.requestedModels.map((model) => String(model).toLowerCase())
      : ['arima', 'garch'];

  return {
    target: typeof config.target === 'string' ? config.target : 'logReturn',
    requestedModels: requestedModels.filter((model) => ['arima', 'garch'].includes(model)),
    trainingWindow: toPositiveInteger(config.trainingWindow, 252),
    forecastHorizon: toPositiveInteger(config.forecastHorizon, 1),
    arimaOrder: normalizeOrder(config.arimaOrder, [1, 0, 1]),
    garchOrder: normalizeOrder(config.garchOrder, [1, 1]),
  };
}

function normalizeOrder(value, fallback) {
  if (!Array.isArray(value) || value.length !== fallback.length) {
    return fallback;
  }
  return value.map((part, index) => toPositiveInteger(part, fallback[index]));
}

function buildPlannedModels(config) {
  const models = {};

  if (config.requestedModels.includes('arima')) {
    models.arima = {
      status: 'planned-not-implemented',
      purpose: 'model stationary directional structure in return-like series',
      order: config.arimaOrder,
      requiredRuntime: 'stats-capable worker or dependency',
    };
  }

  if (config.requestedModels.includes('garch')) {
    models.garch = {
      status: 'planned-not-implemented',
      purpose: 'model volatility clustering for risk scaling',
      order: config.garchOrder,
      requiredRuntime: 'stats-capable worker or dependency',
    };
  }

  return models;
}

function toPositiveInteger(value, fallback) {
  const numericValue = Number(value);
  return Number.isInteger(numericValue) && numericValue > 0 ? numericValue : fallback;
}

function validatePositiveNumberArray(values, name, minimumLength) {
  if (!Array.isArray(values) || values.length < minimumLength) {
    const error = new Error(`${name} must contain at least ${minimumLength} numeric observations`);
    error.statusCode = 400;
    throw error;
  }

  const numericValues = values.map((value) => Number(value));
  if (numericValues.some((value) => !Number.isFinite(value) || value <= 0)) {
    const error = new Error(`${name} must contain only finite positive numbers`);
    error.statusCode = 400;
    throw error;
  }

  return numericValues;
}

function validateNonNegativeNumberArray(values, name, requiredLength) {
  if (!Array.isArray(values) || values.length !== requiredLength) {
    const error = new Error(`${name} must contain exactly ${requiredLength} numeric observations`);
    error.statusCode = 400;
    throw error;
  }

  const numericValues = values.map((value) => Number(value));
  if (numericValues.some((value) => !Number.isFinite(value) || value < 0)) {
    const error = new Error(`${name} must contain only finite non-negative numbers`);
    error.statusCode = 400;
    throw error;
  }

  return numericValues;
}

function computeSimpleReturns(prices) {
  const returns = [];
  for (let index = 1; index < prices.length; index += 1) {
    returns.push(prices[index] / prices[index - 1] - 1);
  }
  return returns;
}

function computeLogReturns(prices) {
  const returns = [];
  for (let index = 1; index < prices.length; index += 1) {
    returns.push(Math.log(prices[index] / prices[index - 1]));
  }
  return returns;
}

function rollingStandardDeviation(values, window) {
  return values.map((_, index) => {
    if (index + 1 < window) {
      return null;
    }
    return standardDeviation(values.slice(index + 1 - window, index + 1));
  });
}

function computeVolatilityRatio(values, shortWindow) {
  const longWindow = shortWindow * 4;
  const shortVolatility = rollingStandardDeviation(values, shortWindow);
  const longVolatility = rollingStandardDeviation(values, longWindow);

  return values.map((_, index) => {
    const shortValue = shortVolatility[index];
    const longValue = longVolatility[index];
    if (!Number.isFinite(shortValue) || !Number.isFinite(longValue) || longValue === 0) {
      return null;
    }
    return shortValue / longValue;
  });
}

function rollingZScore(values, window) {
  return values.map((value, index) => {
    if (index + 1 < window) {
      return null;
    }
    const sample = values.slice(index + 1 - window, index + 1);
    const stdDev = standardDeviation(sample);
    if (stdDev === 0) {
      return 0;
    }
    return (value - mean(sample)) / stdDev;
  });
}

function summarizeAutocorrelation(values, lags) {
  return Object.fromEntries(
    lags.map((lag) => [
      `lag_${lag}`,
      {
        lag,
        value: round(autocorrelation(values, lag)),
        interpretation: interpretAutocorrelation(autocorrelation(values, lag)),
      },
    ]),
  );
}

function summarizeVolatilityClustering(values) {
  const squaredReturns = values.map((value) => value * value);
  const lag1 = autocorrelation(squaredReturns, 1);
  return {
    squaredReturnAutocorrelationLag1: round(lag1),
    signal: Math.abs(lag1) >= 0.2 ? 'elevated' : 'low',
  };
}

function summarizeSeries(values) {
  const finiteValues = values.filter(Number.isFinite);
  return {
    count: finiteValues.length,
    mean: round(mean(finiteValues)),
    standardDeviation: round(standardDeviation(finiteValues)),
    min: round(Math.min(...finiteValues)),
    max: round(Math.max(...finiteValues)),
    latest: round(finiteValues.at(-1)),
  };
}

function buildWarnings(prices, logReturns, rollingVolatility, volumes) {
  const warnings = [
    'Raw prices are accepted for diagnostics, but modeling should use returns, log returns, or normalized features.',
    'ADF, ARIMA, and GARCH are exposed as separate lightweight services; this endpoint only returns descriptive diagnostics.',
  ];

  if (prices.length < 60) {
    warnings.push('Sample has fewer than 60 prices; diagnostics may be unstable.');
  }

  if (standardDeviation(logReturns) === 0) {
    warnings.push('Log returns have zero variance; autocorrelation and volatility diagnostics are not informative.');
  }

  if (rollingVolatility.filter(Number.isFinite).length === 0) {
    warnings.push('Rolling volatility window is too large for the supplied sample.');
  }

  if (!volumes) {
    warnings.push('No volume series supplied; volume z-score features were skipped.');
  }

  return warnings;
}

function autocorrelation(values, lag) {
  if (lag >= values.length) {
    return 0;
  }

  const sample = values.slice(lag);
  const shifted = values.slice(0, values.length - lag);
  const sampleMean = mean(sample);
  const shiftedMean = mean(shifted);
  const numerator = sample.reduce((sum, value, index) => sum + (value - sampleMean) * (shifted[index] - shiftedMean), 0);
  const denominator = Math.sqrt(
    sample.reduce((sum, value) => sum + (value - sampleMean) ** 2, 0) *
      shifted.reduce((sum, value) => sum + (value - shiftedMean) ** 2, 0),
  );

  return denominator === 0 ? 0 : numerator / denominator;
}

function interpretAutocorrelation(value) {
  if (Math.abs(value) < 0.1) {
    return 'low';
  }
  if (Math.abs(value) < 0.3) {
    return 'moderate';
  }
  return 'high';
}

function mean(values) {
  if (values.length === 0) {
    return 0;
  }
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function standardDeviation(values) {
  if (values.length < 2) {
    return 0;
  }
  const average = mean(values);
  const variance = values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function roundNullable(value) {
  return Number.isFinite(value) ? round(value) : null;
}

function round(value) {
  return Number.isFinite(value) ? Number(value.toFixed(6)) : 0;
}
