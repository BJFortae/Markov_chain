import { logReturns, mean, round, validatePositiveSeries, variance } from './statistics.js';

export function createGarchService() {
  return {
    forecast(payload = {}) {
      const prices = validatePositiveSeries(payload.prices, 'prices', 30);
      const config = normalizeConfig(payload.config);
      const returns = logReturns(prices);
      const fit = fitGarch11(returns);
      const forecast = forecastVariance(fit, config.forecastHorizon);

      return {
        model: 'garch-1-1-lite',
        status: 'implemented-grid-search-gaussian-likelihood',
        config,
        inputSummary: {
          priceCount: prices.length,
          returnCount: returns.length,
        },
        parameters: {
          omega: round(fit.omega, 10),
          alpha: round(fit.alpha),
          beta: round(fit.beta),
          persistence: round(fit.alpha + fit.beta),
        },
        currentVolatility: round(Math.sqrt(fit.latestVariance)),
        forecast: {
          steps: config.forecastHorizon,
          volatility: forecast.map((value) => round(Math.sqrt(value))),
          averageVolatility: round(mean(forecast.map((value) => Math.sqrt(value)))),
          direction: forecast.at(-1) > fit.latestVariance ? 'rising' : 'falling_or_stable',
        },
        diagnostics: {
          negativeLogLikelihood: round(fit.negativeLogLikelihood),
          unconditionalVariance: round(fit.unconditionalVariance),
        },
        assumptions: [
          'Fits a GARCH(1,1)-style model with a bounded grid search.',
          'Use volatility forecasts for risk sizing context, not directional prediction.',
        ],
      };
    },
  };
}

function normalizeConfig(config = {}) {
  return {
    forecastHorizon: clampInteger(config.forecastHorizon, 5, 1, 252),
  };
}

function fitGarch11(returns) {
  const centered = returns.map((value) => value - mean(returns));
  const unconditionalVariance = Math.max(variance(centered), 1e-10);
  let best = null;

  for (const alpha of range(0.03, 0.21, 0.03)) {
    for (const beta of range(0.7, 0.98, 0.04)) {
      if (alpha + beta >= 0.995) {
        continue;
      }
      const omega = unconditionalVariance * (1 - alpha - beta);
      const variances = computeVariances(centered, omega, alpha, beta, unconditionalVariance);
      const negativeLogLikelihood = variances.reduce((sum, varianceValue, index) => {
        const safeVariance = Math.max(varianceValue, 1e-10);
        return sum + 0.5 * (Math.log(2 * Math.PI) + Math.log(safeVariance) + (centered[index] ** 2) / safeVariance);
      }, 0);

      if (!best || negativeLogLikelihood < best.negativeLogLikelihood) {
        best = {
          omega,
          alpha,
          beta,
          variances,
          latestVariance: variances.at(-1),
          negativeLogLikelihood,
          unconditionalVariance,
        };
      }
    }
  }

  return best;
}

function computeVariances(returns, omega, alpha, beta, initialVariance) {
  const variances = [initialVariance];
  for (let index = 1; index < returns.length; index += 1) {
    variances[index] = omega + alpha * returns[index - 1] ** 2 + beta * variances[index - 1];
  }
  return variances;
}

function forecastVariance(fit, steps) {
  const forecast = [];
  let next = fit.latestVariance;
  for (let step = 0; step < steps; step += 1) {
    next = fit.omega + (fit.alpha + fit.beta) * next;
    forecast.push(next);
  }
  return forecast;
}

function range(start, end, step) {
  const values = [];
  for (let value = start; value <= end + 1e-12; value += step) {
    values.push(Number(value.toFixed(8)));
  }
  return values;
}

function clampInteger(value, fallback, min, max) {
  const numeric = Number(value);
  if (!Number.isInteger(numeric)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, numeric));
}
