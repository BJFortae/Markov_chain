import { difference, ols, round, validatePositiveSeries } from './statistics.js';

const CRITICAL_VALUES = {
  '1%': -3.43,
  '5%': -2.86,
  '10%': -2.57,
};

export function createAdfService() {
  return {
    test(payload = {}) {
      const prices = validatePositiveSeries(payload.prices, 'prices', 20);
      const lags = positiveInteger(payload.config?.lags, 1);
      const seriesName = payload.config?.series === 'close' ? 'close' : 'logReturn';
      const series = seriesName === 'close' ? prices : prices.slice(1).map((price, index) => Math.log(price / prices[index]));
      const result = adf(series, lags);

      return {
        model: 'augmented-dickey-fuller',
        status: 'implemented-lightweight-ols',
        inputSummary: {
          sourceSeries: seriesName,
          observationCount: series.length,
          lags,
        },
        testStatistic: round(result.testStatistic),
        coefficient: round(result.coefficient),
        standardError: round(result.standardError),
        criticalValues: CRITICAL_VALUES,
        stationaryAt5Percent: result.testStatistic < CRITICAL_VALUES['5%'],
        interpretation:
          result.testStatistic < CRITICAL_VALUES['5%']
            ? 'Reject unit-root null at approximate 5% critical value; series is likely stationary.'
            : 'Fail to reject unit-root null at approximate 5% critical value; series may be non-stationary.',
        assumptions: [
          'Uses a dependency-light OLS implementation with approximate no-trend critical values.',
          'Use this as a modeling guardrail, not a formal econometrics report.',
        ],
      };
    },
  };
}

function adf(series, lags) {
  const delta = difference(series);
  const x = [];
  const y = [];

  for (let index = lags; index < delta.length; index += 1) {
    const row = [1, series[index]];
    for (let lag = 1; lag <= lags; lag += 1) {
      row.push(delta[index - lag]);
    }
    x.push(row);
    y.push(delta[index]);
  }

  const fit = ols(x, y);
  const coefficient = fit.coefficients[1];
  const standardError = fit.standardErrors[1] || 1e-10;
  return {
    coefficient,
    standardError,
    testStatistic: coefficient / standardError,
  };
}

function positiveInteger(value, fallback) {
  const numeric = Number(value);
  return Number.isInteger(numeric) && numeric >= 0 ? numeric : fallback;
}
