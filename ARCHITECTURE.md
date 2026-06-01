# ARCHITECTURE

## OBVIOUS FIRST: ASSUMPTIONS

These are intentionally repeated here so they are hard to miss.

- Observable analysis is real and implemented.
- Time-series diagnostics are implemented as lightweight summaries, not full ADF/ARIMA/GARCH estimators.
- ARIMA/GARCH exists only as a planned forecast contract.
- Hidden-regime v2 supports a real diagonal-Gaussian HMM mode plus a deterministic proxy fallback.
- Neural-network research is documented as future worker-backed infrastructure.
- Callers provide already-cleaned, chronologically ordered numeric inputs.
- No persistence, orchestration, vendor market data, or auth layer exists yet.
- Local MySQL can be used as an optional read-only market-data source.
- v2 is designed to preserve forward compatibility with a real HMM or adjacent hidden-state model later.

---

## OBVIOUS FIRST: KEY PRODUCT DECISIONS MADE IN THE ABSENCE OF REQUIREMENTS

1. **Built the hidden-regime path in layers**  
   Proxy mode remains explicit, while real HMM mode is available when enough observations are supplied.
2. **Kept the service stateless**  
   There was no requirement for accounts, saved jobs, or async training, so I did not invent those systems.
3. **Added a v2 hidden-regime API instead of breaking v1**  
   This gives a cleaner future contract without forcing migrations immediately.
4. **Exposed schema/assumption metadata at runtime**  
   Since no OpenAPI or protobuf contract was requested, the service returns machine-readable schema guidance directly.
5. **Separated working observable logic from hidden-regime proxy logic**  
   This keeps the implementation auditable and makes the future replacement boundary obvious.
6. **Added diagnostics before heavier time-series models**  
   The research links emphasize stationarity and volatility behavior, so the first time-series surface reports transformations and warnings before adding model-fitting dependencies.

---

## Overview

This service turns two reference ideas into a deployable API:

1. **Observable Markov Chain analysis** for regime classification from price history.
2. **Hidden-regime analysis contracts** that are intentionally stubbed but useful for integration and future model evolution.

The implementation is deliberately lean: pure Node.js, no framework, no database dependency, and explicit seams where production services can be swapped in.

---

## System goals

- Ship a working backend quickly.
- Keep assumptions explicit.
- Preserve a clean line between what is real now and what is scaffolded for later.
- Provide a credible upgrade path from toy/stateless service to production quant research API.

---

## Runtime layout

- `src/server.js` — HTTP server bootstrap.
- `public/` — lightweight browser dashboard assets.
- `lib/app.js` — route handling and dependency composition.
- `lib/services/observableMarkovService.js` — observable regime model.
- `lib/services/mysqlMarketDataService.js` — optional local OHLCV reader.
- `lib/services/timeSeriesDiagnosticsService.js` — time-series transformations and diagnostics.
- `lib/services/adfService.js` — stationarity diagnostics.
- `lib/services/arimaService.js` — ARIMA-style directional forecasts.
- `lib/services/garchService.js` — GARCH(1,1)-style volatility forecasts.
- `lib/services/hiddenRegimeService.js` — v1 compatibility + v2 contract-first hidden-regime service.
- `docs/NEURAL_NETWORKS.md` — future ML architecture boundary.
- `lib/math.js` — matrix/vector utilities.
- `lib/storage.js` — request JSON parsing.
- `tests/app.test.js` — endpoint-level verification.
- `examples/hidden-regime-v2-request.json` — canonical v2 hidden-regime example.

---

## Request flow

1. HTTP request hits the Node server.
2. `buildApp()` routes to the matching endpoint.
3. Endpoint delegates to a service module.
4. Service validates input, computes output, and returns JSON.
5. Response includes explicit assumptions, product decisions, and stub metadata where relevant.

---

## Services

### Browser dashboard

**Route:** `GET /`

The dashboard is a lightweight static UI served by the same Node process. It calls `POST /api/v1/reports/mysql/regime` and renders the current observable state, hidden-regime probabilities, time-series diagnostics, warnings, and raw JSON.

---

### 0) MySQL market-data preparation service

**Endpoint:** `POST /api/v1/market-data/mysql/prepare`

**Combined report endpoint:** `POST /api/v1/reports/mysql/regime`

This optional service reads local `spx_daily` rows and shapes them for the analysis services.

It:

- reads OHLCV rows from MySQL
- filters out non-trading rows where `close` is `NULL` by default
- returns close prices and volume arrays
- returns ready-to-use payloads for observable Markov, time-series diagnostics, and hidden-regime v2
- derives lightweight hidden-regime features from local OHLCV data

The combined report endpoint then passes those payloads through:

- observable Markov analysis
- time-series diagnostics
- hidden-regime v2 proxy analysis

and returns a single current regime report.

It does **not**:

- mutate the database
- fetch vendor data
- run model analysis directly

---

### 1) Observable Markov service

**Endpoint:** `POST /api/v1/observable/analyze`

This is the fully working part of the service.

It:

- derives rolling lookback returns from prices
- classifies each observation into `bull`, `bear`, or `sideways`
- counts state-to-state transitions
- normalizes into a transition matrix
- computes one-step and n-step forecasts
- approximates the stationary distribution

#### Input contract

- `prices: number[]`
- optional `config`
  - `lookbackPeriod`
  - `bullThreshold`
  - `bearThreshold`
  - `forecastSteps`

#### Output highlights

- derived observations with regime labels
- transition counts
- transition matrix
- current state
- one-step forecast
- multi-step forecast
- stationary distribution
- explicit assumptions

#### Observable-model assumptions

- first-order Markov behavior
- time-homogeneous transitions over the sample window
- fixed threshold regime definitions
- clean, ordered closing-price input

---

### 2) Time-series diagnostics service

**Endpoint:** `POST /api/v1/time-series/diagnose`

This is a lightweight diagnostic layer aligned with the research emphasis on stationarity, returns, volatility, and validation discipline.

It:

- validates positive price series and optional non-negative volume series
- derives simple returns and log returns
- computes rolling volatility
- computes a short/long volatility ratio
- computes optional rolling volume z-scores
- reports autocorrelation at caller-provided lags
- returns explicit warnings about raw price modeling and unimplemented econometric estimators

It does **not**:

- run an Augmented Dickey-Fuller stationarity test
- fit ARIMA
- fit GARCH
- generate trading signals

#### ARIMA/GARCH contract

**Endpoint:** `POST /api/v1/time-series/forecast`

This endpoint validates and describes a future ARIMA/GARCH research job. It returns:

- requested model families
- ARIMA/GARCH orders
- data-readiness checks
- walk-forward validation plan
- leakage-control requirements

It intentionally does not return fitted parameters or forecasts.

#### Implemented ADF / ARIMA / GARCH services

The dashboard also calls three lightweight modeling services through the combined MySQL regime report:

- `POST /api/v1/adf/test` estimates an Augmented Dickey-Fuller test statistic with OLS and approximate no-trend critical values.
- `POST /api/v1/arima/forecast` fits ARIMA-style dynamics with conditional OLS over log returns by default.
- `POST /api/v1/garch/forecast` fits a GARCH(1,1)-style model with a bounded Gaussian-likelihood grid search.

These are intended to add stationarity, direction, and volatility context to the dashboard. They are not replacements for a full econometrics package.

---

### 3) Hidden-regime service

This service has two v2 modes:

- `proxy`: deterministic integration fallback for short samples
- `hmm`: real diagonal-Gaussian HMM fitting with Baum-Welch and Viterbi decoding

#### v1 endpoint

**Endpoint:** `POST /api/v1/hidden-regime/analyze`

Purpose:

- preserve the original simple request shape
- return deterministic placeholder regime probabilities
- expose migration guidance toward v2

#### v2 endpoint

**Endpoint:** `POST /api/v2/hidden-regime/analyze`

Purpose:

- accept timestamped observation sequences with named features
- fit a real HMM when `modelConfig.inferenceMode` is `hmm`
- preserve proxy mode for integration and short-sample workflows
- provide model metadata for downstream consumers

**Schema endpoint:** `GET /api/v2/hidden-regime/schema`

#### Why v2 exists

The original `emissions` array was too loose for a realistic long-term design. v2 introduces:

- timestamped observations
- explicit feature vectors
- optional `modelConfig`
- feature coverage reporting
- transition-matrix proxy output
- HMM-shaped contract metadata for emissions, training, and decoding
- trained transition matrix, emission parameters, posterior probabilities, and decoded path in HMM mode
- calibrated semantic state labels based on learned emission risk profiles
- assumptions + product decisions in the response

#### v2 request shape

- `observations[]`
  - `timestamp`
  - `features`
  - optional `metadata`
- optional `states[]`
- optional `modelConfig`
  - `forecastHorizon`
  - `smoothingWindow`
  - `expectedFeatures[]`

#### Current v2 proxy behavior

In proxy mode, the service:

- validates the v2 request contract
- scores the latest feature vector with deterministic weights
- derives proxy regime probabilities
- builds a proxy transition matrix
- projects a multi-step forecast distribution
- reports missing/covered expected features

It does **not**:

- estimate emissions from data
- decode latent paths with Viterbi
- fit transitions with Baum-Welch

#### Current v2 HMM behavior

In HMM mode, the service:

- requires enough observations for the requested state and feature count
- uses `expectedFeatures` as the emission feature vector
- standardizes features internally
- initializes states deterministically from feature scores
- fits a diagonal-Gaussian HMM with Baum-Welch
- computes posterior state probabilities with forward/backward
- decodes the most likely hidden path with Viterbi
- maps learned raw states onto semantic labels such as `risk_on`, `risk_off`, and `transition`
- projects forecast distributions through the fitted transition matrix

It still does **not**:

- persist trained parameters
- run multiple random initializations
- support full-covariance Gaussian emissions
- support neural emissions
- perform model selection over state counts

#### HMM state calibration

HMM state indexes are arbitrary. After training, the service inspects each state's learned emission means and computes a risk profile:

- higher returns reduce risk score
- higher rolling volatility increases risk score
- positive volume shocks increase risk score
- credit/liquidity stress features increase risk score when present

For the default labels:

- lowest risk score maps to `risk_on`
- highest risk score maps to `risk_off`
- remaining states map to the remaining semantic labels such as `transition`

The response includes `calibration.semanticToRawState` and per-state profile metadata so the mapping is auditable.

---

## Data and persistence

### Current state

The service is stateless. It does not persist:

- requests
- trained models
- user configs
- audit history
- backtest jobs

### Production expectation

A real deployment would add Postgres for:

- users/workspaces
- uploaded instruments and watchlists
- model metadata and versions
- backtest jobs and results
- inference audit logs
- saved feature snapshots

Redis or a queue runner would likely follow for training/backfill jobs.

---

## External integrations

### Current

None required at runtime.

### Planned

- market data API (OHLCV, funding, vol, spreads)
- macro/cross-asset feature pipeline
- model training jobs
- registry/storage for serialized HMM parameters
- worker execution for asynchronous training/inference tasks

---

## Deployment model

This implementation is compatible with:

- **Render** as a long-running Node web service
- **Vercel** after a thin adapter layer

Render is the easier default because the service is currently a standard Node HTTP server.

---

## Future evolution

Recommended sequence:

1. Add market-data ingestion.
2. Add Postgres schema + migrations.
3. Persist feature snapshots and model metadata.
4. Replace the hidden-regime proxy with a trained HMM service.
5. Add background workers for model fitting/backtests.
6. Add auth, rate limiting, and per-user research workspaces.
