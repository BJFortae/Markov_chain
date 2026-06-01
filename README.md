# Markov Chains Service

A small backend service inspired by the reference writeups on:

- observable Markov-chain regime modeling
- hidden-state / hidden-regime market modeling

This repo now ships:

- a lightweight browser dashboard for reading the MySQL regime report
- a working **observable Markov-chain API**
- a **local MySQL market-data preparation API** for shaping `spx_daily` rows into analysis payloads
- a one-call **MySQL regime report API** that runs prepared data through the analysis stack
- a lightweight **time-series diagnostics API** for returns, volatility, and autocorrelation summaries
- lightweight **ADF, ARIMA, and GARCH services** for stationarity, directional expectation, and volatility context
- a legacy-compatible **v1 hidden-regime stub**
- a richer **v2 hidden-regime API** with proxy mode plus real diagonal-Gaussian HMM mode

---

## OBVIOUS FIRST: ASSUMPTIONS

These are intentionally front-and-center.

- The observable API is a real first-order Markov-chain analysis over caller-supplied prices.
- The time-series API provides diagnostics only; it does not run ADF, ARIMA, or GARCH fits yet.
- Hidden-regime v2 can train a real diagonal-Gaussian HMM when `modelConfig.inferenceMode` is `hmm`.
- Hidden-regime proxy mode remains available for short samples and integration testing.
- Neural-network research is documented as future worker-backed infrastructure, not implemented in-process.
- No external market data provider, feature store, database, or model registry is wired in today.
- MySQL is optional and used only by the local market-data preparation endpoint.
- Hidden-regime probabilities are deterministic proxy outputs designed to unblock integration, not investment-grade inference.
- The service is stateless by product choice because persistence/job requirements were not provided.

---

## OBVIOUS FIRST: KEY PRODUCT DECISIONS MADE WITHOUT FULL REQUIREMENTS

These are the main judgment calls made to keep the project honest and usable.

1. **Contract-first over fake intelligence**  
   I kept hidden-regime endpoints explicit stubs instead of pretending we had real latent-state inference.
2. **Stateless Node service first**  
   I optimized for something deployable now rather than inventing background workers, auth, and persistence requirements.
3. **Support both v1 and v2 hidden-regime shapes**  
   v1 remains compatible for simple clients; v2 introduces the better long-term request/response contract.
4. **Schema endpoint added for v2**  
   Since there was no formal API spec requirement, I exposed a machine-readable schema summary at runtime.
5. **Docs repeat assumptions on purpose**  
   They are duplicated across README, ARCHITECTURE, and SETUP so nobody misses what is real vs stubbed.

---

## What the service does today

### Observable API (`POST /api/v1/observable/analyze`)

- classifies market observations into `bull` / `bear` / `sideways`
- builds a transition matrix from price history
- returns one-step and multi-step regime forecasts
- estimates a stationary distribution
- keeps sparse transition matrices row-stochastic with explicit warnings

### MySQL market-data preparation API (`POST /api/v1/market-data/mysql/prepare`)

- reads local `spx_daily` OHLCV rows
- filters out rows where `close` is `NULL` by default
- returns `prices` and `volume` arrays
- returns ready-to-use payloads for observable, time-series, and hidden-regime APIs

### MySQL regime report API (`POST /api/v1/reports/mysql/regime`)

- reads local MySQL market data once
- runs observable Markov analysis
- runs time-series diagnostics
- runs hidden-regime v2 proxy analysis
- returns a combined current regime report

### Time-series diagnostics API (`POST /api/v1/time-series/diagnose`)

- transforms prices into simple returns and log returns
- summarizes rolling volatility and volatility-ratio features
- reports autocorrelation by configured lags
- optionally derives volume z-score features
- returns warnings about raw price modeling and unimplemented ADF/ARIMA/GARCH estimators

### ADF / ARIMA / GARCH APIs

- `POST /api/v1/adf/test` tests whether a selected series is likely stationary
- `POST /api/v1/arima/forecast` estimates short-horizon directional return context
- `POST /api/v1/garch/forecast` estimates short-horizon volatility context

### Hidden-regime v1 API (`POST /api/v1/hidden-regime/analyze`)

- keeps the original simple `emissions` contract
- returns deterministic placeholder regime probabilities
- includes stubbed-service metadata and migration hints

### Hidden-regime v2 API (`POST /api/v2/hidden-regime/analyze`)

- accepts timestamped observation sequences with named features
- validates a more realistic future HMM input shape
- can fit a diagonal-Gaussian HMM with Baum-Welch and Viterbi decoding
- calibrates learned raw states onto semantic labels such as `risk_on`, `risk_off`, and `transition`
- can return deterministic proxy regime probabilities and forecast distribution when requested
- exposes feature coverage, transition-matrix proxy, assumptions, and product decisions
- pairs with `GET /api/v2/hidden-regime/schema`

---

## What the service does **not** do yet

- run neural latent-state models
- persist trained HMM parameters in a model registry
- run ADF, ARIMA, or GARCH estimators
- train or serve neural networks
- fetch market data from external providers
- persist models, jobs, or users in a database
- run asynchronous training/backfill jobs

Those gaps are deliberate and documented in both API responses and docs.

---

## Run

### Prerequisites

- Node.js 20+ (tested here with Node 25)

### Install

```bash
npm install
```

### Start locally

```bash
npm start
```

Server defaults to:

- `http://localhost:3000`

### Run tests

```bash
npm test
```

---

## Use

### Dashboard

```bash
cp .env.example .env.local
npm start
```

Open:

- `http://localhost:3001`

### Health check

```bash
curl http://localhost:3000/health
```

### Observable Markov analysis

```bash
curl -X POST http://localhost:3000/api/v1/observable/analyze \
  -H 'content-type: application/json' \
  --data @examples/observable-request.json
```

### MySQL market-data preparation

```bash
MYSQL_DATABASE=trading_research MYSQL_USER=root MYSQL_PASSWORD='' npm start

curl -X POST http://localhost:3000/api/v1/market-data/mysql/prepare \
  -H 'content-type: application/json' \
  --data @examples/mysql-market-data-prepare-request.json
```

### MySQL regime report

```bash
MYSQL_DATABASE=trading_research MYSQL_USER=root MYSQL_PASSWORD='' npm start

curl -X POST http://localhost:3000/api/v1/reports/mysql/regime \
  -H 'content-type: application/json' \
  --data @examples/mysql-regime-report-request.json
```

### Time-series diagnostics

```bash
curl -X POST http://localhost:3000/api/v1/time-series/diagnose \
  -H 'content-type: application/json' \
  --data @examples/time-series-diagnose-request.json
```

### ARIMA/GARCH forecast contract

```bash
curl -X POST http://localhost:3000/api/v1/time-series/forecast \
  -H 'content-type: application/json' \
  --data @examples/time-series-forecast-request.json
```

### Hidden-regime v1 analysis

```bash
curl -X POST http://localhost:3000/api/v1/hidden-regime/analyze \
  -H 'content-type: application/json' \
  --data @examples/hidden-regime-request.json
```

### Hidden-regime v2 analysis

```bash
curl -X POST http://localhost:3000/api/v2/hidden-regime/analyze \
  -H 'content-type: application/json' \
  --data @examples/hidden-regime-v2-request.json
```

### Hidden-regime v2 schema

```bash
curl http://localhost:3000/api/v2/hidden-regime/schema
```

### Assumptions endpoint

```bash
curl http://localhost:3000/api/v1/assumptions
```

---

## Project structure

- `src/server.js` — entrypoint
- `lib/app.js` — routes
- `lib/services/observableMarkovService.js` — working observable model
- `lib/services/mysqlMarketDataService.js` — optional local MySQL OHLCV reader and payload shaper
- `lib/services/timeSeriesDiagnosticsService.js` — returns/log-return, volatility, and autocorrelation diagnostics
- `lib/services/hiddenRegimeService.js` — v1 compatibility + v2 contract-first hidden-regime service
- `docs/NEURAL_NETWORKS.md` — future worker-backed ML architecture notes
- `lib/math.js` — matrix utilities
- `tests/app.test.js` — tests
- `examples/*.json` — sample requests
- `ARCHITECTURE.md` — system design
- `SETUP.md` — environment and deployment setup

---

## Deployment

### Render

Recommended for the current implementation.

- Create a new Web Service.
- Point it at this project.
- Build command: `npm install`
- Start command: `npm start`
- `PORT` is supplied by Render automatically.

### Vercel

Possible, but this codebase is still structured as a Node server, not a native serverless handler.

Add a thin adapter around `buildApp()` if serverless deployment is required.

---

## Highest-value next step

Replace the hidden-regime proxy with a trained HMM pipeline backed by real market data and Postgres-backed model/job storage.
