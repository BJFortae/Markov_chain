# ARCHITECTURE

## OBVIOUS FIRST: ASSUMPTIONS

These are intentionally repeated here so they are hard to miss.

- Observable analysis is real and implemented.
- Hidden-regime analysis is still a contract-first deterministic proxy, not a trained latent-state model.
- Callers provide already-cleaned, chronologically ordered numeric inputs.
- No persistence, orchestration, vendor market data, or auth layer exists yet.
- v2 is designed to preserve forward compatibility with a real HMM or adjacent hidden-state model later.

---

## OBVIOUS FIRST: KEY PRODUCT DECISIONS MADE IN THE ABSENCE OF REQUIREMENTS

1. **Built the hidden-regime path as explicit scaffolding**  
   Better to be honest about missing research infrastructure than hide it behind vague model language.
2. **Kept the service stateless**  
   There was no requirement for accounts, saved jobs, or async training, so I did not invent those systems.
3. **Added a v2 hidden-regime API instead of breaking v1**  
   This gives a cleaner future contract without forcing migrations immediately.
4. **Exposed schema/assumption metadata at runtime**  
   Since no OpenAPI or protobuf contract was requested, the service returns machine-readable schema guidance directly.
5. **Separated working observable logic from hidden-regime proxy logic**  
   This keeps the implementation auditable and makes the future replacement boundary obvious.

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
- `lib/app.js` — route handling and dependency composition.
- `lib/services/observableMarkovService.js` — observable regime model.
- `lib/services/hiddenRegimeService.js` — v1 compatibility + v2 contract-first hidden-regime service.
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

### 2) Hidden-regime service

This is the intentionally incomplete part of the service.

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
- mimic the shape a future hidden-state model would need
- provide richer metadata for downstream consumers now

**Schema endpoint:** `GET /api/v2/hidden-regime/schema`

#### Why v2 exists

The original `emissions` array was too loose for a realistic long-term design. v2 introduces:

- timestamped observations
- explicit feature vectors
- optional `modelConfig`
- feature coverage reporting
- transition-matrix proxy output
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

#### Current v2 stub behavior

The service:

- validates the v2 request contract
- scores the latest feature vector with deterministic weights
- derives proxy regime probabilities
- builds a proxy transition matrix
- projects a multi-step forecast distribution
- reports missing/covered expected features

It does **not**:

- train an HMM
- estimate emissions from data
- decode latent paths with Viterbi
- fit transitions with Baum-Welch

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
