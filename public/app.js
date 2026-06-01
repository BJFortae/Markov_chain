const form = document.querySelector('#report-form');
const statusEl = document.querySelector('#status');
const runButton = form.querySelector('button');

const fields = {
  startDate: document.querySelector('#start-date'),
  endDate: document.querySelector('#end-date'),
  limit: document.querySelector('#limit'),
  featureWindow: document.querySelector('#feature-window'),
  forecastSteps: document.querySelector('#forecast-steps'),
  smoothingAlpha: document.querySelector('#smoothing-alpha'),
};

const output = {
  currentState: document.querySelector('#current-state'),
  rowCount: document.querySelector('#row-count'),
  dateRange: document.querySelector('#date-range'),
  hiddenState: document.querySelector('#hidden-state'),
  forecastStepsLabel: document.querySelector('#forecast-steps-label'),
  observableBars: document.querySelector('#observable-bars'),
  hiddenBars: document.querySelector('#hidden-bars'),
  returnMean: document.querySelector('#return-mean'),
  volLatest: document.querySelector('#vol-latest'),
  autocorrLag: document.querySelector('#autocorr-lag'),
  adfStat: document.querySelector('#adf-stat'),
  adfRead: document.querySelector('#adf-read'),
  arimaReturn: document.querySelector('#arima-return'),
  arimaDirection: document.querySelector('#arima-direction'),
  garchVol: document.querySelector('#garch-vol'),
  garchDirection: document.querySelector('#garch-direction'),
  warningCount: document.querySelector('#warning-count'),
  warnings: document.querySelector('#warnings'),
  rawJson: document.querySelector('#raw-json'),
};

fields.endDate.value = new Date().toISOString().slice(0, 10);

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  await runReport();
});

runReport();

async function runReport() {
  setStatus('Loading', 'loading');
  runButton.disabled = true;

  try {
    const response = await fetch('/api/v1/reports/mysql/regime', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(buildRequest()),
    });
    const report = await response.json();

    if (!response.ok) {
      throw new Error(report.error || 'Report request failed');
    }

    renderReport(report);
    setStatus('Updated', '');
  } catch (error) {
    renderError(error);
    setStatus('Error', 'error');
  } finally {
    runButton.disabled = false;
  }
}

function buildRequest() {
  const featureWindow = toNumber(fields.featureWindow.value, 20);
  const forecastSteps = toNumber(fields.forecastSteps.value, 5);

  return {
    marketData: {
      table: 'spx_daily',
      startDate: fields.startDate.value || undefined,
      endDate: fields.endDate.value || undefined,
      limit: toNumber(fields.limit.value, 500),
      featureWindow,
      columns: {
        date: 'date',
        open: 'open',
        high: 'high',
        low: 'low',
        close: 'close',
        volume: 'volume',
        dailyReturn: 'daily_return',
      },
    },
    observableConfig: {
      lookbackPeriod: featureWindow,
      bullThreshold: 0.02,
      bearThreshold: -0.02,
      forecastSteps,
      smoothingAlpha: toNumber(fields.smoothingAlpha.value, 0.25),
    },
    timeSeriesConfig: {
      rollingWindow: featureWindow,
      autocorrelationLags: [1, 5, featureWindow],
      includeSeries: false,
    },
    hiddenRegimeStates: ['risk_on', 'risk_off', 'transition'],
    hiddenRegimeConfig: {
      inferenceMode: 'hmm',
      forecastHorizon: forecastSteps,
      smoothingWindow: Math.max(2, Math.min(20, Math.round(featureWindow / 4))),
      decodeMethod: 'viterbi',
      emissionModel: 'gaussian-diagonal',
      maxIterations: 40,
      tolerance: 0.0001,
    },
    adfConfig: {
      series: 'logReturn',
      lags: 1,
    },
    arimaConfig: {
      target: 'logReturn',
      p: 1,
      d: 0,
      q: 1,
      forecastHorizon: forecastSteps,
    },
    garchConfig: {
      forecastHorizon: forecastSteps,
    },
  };
}

function renderReport(report) {
  const range = report.inputSummary?.range ?? {};
  const observableForecast = report.observable?.multiStepForecast ?? {};
  const hiddenForecast = report.hiddenRegime?.forecastDistribution ?? {};
  const hiddenDistribution = report.hiddenRegime?.currentRegimeProbabilities ?? {};
  const logReturns = report.timeSeries?.transformations?.logReturns ?? {};
  const volatility = report.timeSeries?.transformations?.rollingVolatility ?? {};
  const autocorr = report.timeSeries?.autocorrelation?.lag_1 ?? {};
  const adf = report.adf ?? {};
  const arima = report.arima?.forecast ?? {};
  const garch = report.garch?.forecast ?? {};

  output.currentState.textContent = formatLabel(report.currentState);
  output.rowCount.textContent = formatInteger(report.inputSummary?.rowCount);
  output.dateRange.textContent = range.start && range.end ? `${range.start} to ${range.end}` : '-';
  output.hiddenState.textContent = formatLabel(hiddenForecast.mostLikelyState);
  output.forecastStepsLabel.textContent = observableForecast.steps ? `${observableForecast.steps} steps` : '-';

  renderBars(output.observableBars, observableForecast.distribution ?? {});
  renderBars(output.hiddenBars, hiddenDistribution);

  output.returnMean.textContent = formatPercent(logReturns.mean);
  output.volLatest.textContent = formatPercent(volatility.latest);
  output.autocorrLag.textContent = formatDecimal(autocorr.value);
  output.adfStat.textContent = formatDecimal(adf.testStatistic);
  output.adfRead.textContent = adf.stationaryAt5Percent ? 'likely stationary' : 'unit-root caution';
  output.arimaReturn.textContent = formatPercent(arima.cumulativeExpectedReturn);
  output.arimaDirection.textContent = arima.direction ? `${arima.direction} expected return` : 'expected return';
  output.garchVol.textContent = formatPercent(garch.averageVolatility);
  output.garchDirection.textContent = garch.direction ? `${garch.direction} volatility` : 'vol forecast';
  renderWarnings(report.warnings ?? []);
  output.rawJson.textContent = JSON.stringify(report, null, 2);
}

function renderBars(container, distribution) {
  const entries = Object.entries(distribution);
  container.replaceChildren();

  if (entries.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'subvalue';
    empty.textContent = 'No distribution returned.';
    container.append(empty);
    return;
  }

  for (const [name, value] of entries) {
    const row = document.createElement('div');
    row.className = 'bar-row';

    const label = document.createElement('div');
    label.className = 'bar-label';
    label.innerHTML = `<span>${formatLabel(name)}</span><strong>${formatPercent(value)}</strong>`;

    const track = document.createElement('div');
    track.className = 'track';

    const fill = document.createElement('div');
    fill.className = 'fill';
    fill.style.width = `${Math.max(0, Math.min(1, Number(value) || 0)) * 100}%`;

    track.append(fill);
    row.append(label, track);
    container.append(row);
  }
}

function renderWarnings(warnings) {
  output.warningCount.textContent = String(warnings.length);
  output.warnings.replaceChildren();

  for (const warning of warnings) {
    const item = document.createElement('li');
    item.textContent = warning;
    output.warnings.append(item);
  }
}

function renderError(error) {
  output.currentState.textContent = '-';
  output.hiddenState.textContent = '-';
  output.rawJson.textContent = JSON.stringify({ error: error.message }, null, 2);
  renderWarnings([error.message]);
}

function setStatus(text, className) {
  statusEl.textContent = text;
  statusEl.className = `status ${className}`.trim();
}

function toNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function formatInteger(value) {
  return Number.isFinite(Number(value)) ? Number(value).toLocaleString() : '-';
}

function formatPercent(value) {
  const number = Number(value);
  return Number.isFinite(number) ? `${(number * 100).toFixed(2)}%` : '-';
}

function formatDecimal(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(3) : '-';
}

function formatLabel(value) {
  if (!value) {
    return '-';
  }
  return String(value)
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}
