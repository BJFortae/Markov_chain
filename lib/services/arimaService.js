import { difference, dot, logReturns, ols, round, validatePositiveSeries } from './statistics.js';

export function createArimaService() {
  return {
    forecast(payload = {}) {
      const prices = validatePositiveSeries(payload.prices, 'prices', 30);
      const config = normalizeConfig(payload.config);
      const sourceSeries = config.target === 'close' ? prices.map(Math.log) : logReturns(prices);
      const stationarySeries = difference(sourceSeries, config.d);
      const fit = fitArima(stationarySeries, config);
      const forecast = forecastArima(stationarySeries, fit, config);

      return {
        model: 'arima-lite',
        status: 'implemented-lightweight-conditional-ols',
        config,
        inputSummary: {
          priceCount: prices.length,
          sourceSeries: config.target,
          fittedObservationCount: stationarySeries.length,
        },
        coefficients: {
          intercept: round(fit.coefficients[0]),
          ar: fit.coefficients.slice(1, 1 + config.p).map((value) => round(value)),
          ma: fit.coefficients.slice(1 + config.p).map((value) => round(value)),
        },
        residualStandardDeviation: round(Math.sqrt(fit.sigma2)),
        forecast: {
          steps: config.forecastHorizon,
          values: forecast.values.map((value) => round(value)),
          cumulativeExpectedReturn: round(forecast.values.reduce((sum, value) => sum + value, 0)),
          direction: forecast.values.reduce((sum, value) => sum + value, 0) >= 0 ? 'positive' : 'negative',
        },
        assumptions: [
          'Fits ARIMA-style dynamics with conditional OLS and lagged residual terms.',
          'Forecast values are on the modeled stationary series, usually log returns.',
          'Use as directional context beside regime models, not a standalone trading signal.',
        ],
      };
    },
  };
}

function normalizeConfig(config = {}) {
  return {
    target: config.target === 'close' ? 'close' : 'logReturn',
    p: clampInteger(config.p, 1, 0, 5),
    d: clampInteger(config.d, 0, 0, 2),
    q: clampInteger(config.q, 1, 0, 5),
    forecastHorizon: clampInteger(config.forecastHorizon, 5, 1, 252),
  };
}

function fitArima(series, config) {
  let residuals = Array(series.length).fill(0);
  let fit = null;

  for (let iteration = 0; iteration < 4; iteration += 1) {
    const { x, y } = buildDesign(series, residuals, config);
    fit = ols(x, y);
    residuals = Array(series.length).fill(0);
    const offset = Math.max(config.p, config.q);
    fit.residuals.forEach((residual, index) => {
      residuals[index + offset] = residual;
    });
  }

  return fit;
}

function buildDesign(series, residuals, config) {
  const x = [];
  const y = [];
  const offset = Math.max(config.p, config.q);

  for (let index = offset; index < series.length; index += 1) {
    const row = [1];
    for (let lag = 1; lag <= config.p; lag += 1) {
      row.push(series[index - lag]);
    }
    for (let lag = 1; lag <= config.q; lag += 1) {
      row.push(residuals[index - lag] ?? 0);
    }
    x.push(row);
    y.push(series[index]);
  }

  return { x, y };
}

function forecastArima(series, fit, config) {
  const values = [...series];
  const residuals = Array(config.q).fill(0);
  const forecasts = [];

  for (let step = 0; step < config.forecastHorizon; step += 1) {
    const row = [1];
    for (let lag = 1; lag <= config.p; lag += 1) {
      row.push(values[values.length - lag] ?? 0);
    }
    for (let lag = 1; lag <= config.q; lag += 1) {
      row.push(residuals[lag - 1] ?? 0);
    }
    const next = dot(row, fit.coefficients);
    forecasts.push(next);
    values.push(next);
    residuals.unshift(0);
    residuals.length = config.q;
  }

  return { values: forecasts };
}

function clampInteger(value, fallback, min, max) {
  const numeric = Number(value);
  if (!Number.isInteger(numeric)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, numeric));
}
