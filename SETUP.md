# SETUP

## OBVIOUS FIRST: ASSUMPTIONS

- You can run the current repo with only Node.js and npm.
- You do **not** need Postgres, Redis, or market data credentials for the current implementation.
- Hidden-regime v2 is a contract-validation/proxy layer, not a real training/inference stack.
- Future production deployment will need persistence and background job infrastructure, but that is intentionally absent today.

---

## OBVIOUS FIRST: KEY PRODUCT DECISIONS MADE WITHOUT FULL REQUIREMENTS

1. **Zero required infrastructure for local boot**  
   I kept local setup minimal so the repo is runnable immediately.
2. **Document future infra separately from current infra**  
   This avoids confusing “nice later” dependencies with “required now” dependencies.
3. **Added a runtime schema endpoint for v2 hidden-regime setup**  
   That makes integration easier before a formal API-spec toolchain exists.
4. **Kept hidden-regime setup notes explicit about stubs**  
   Consumers should know exactly what they are wiring into.

---

## Environment

### Required now

- Node.js 20+
- npm 10+

### Optional later for production

- Postgres 15+
- Redis or another queue/cache layer
- external market data provider credentials
- object storage or model registry backing store

---

## Local setup

From the project directory:

```bash
npm install
npm start
```

Run tests:

```bash
npm test
```

Server default:

- `http://localhost:3000`

---

## Environment variables

### Current implementation

- `PORT` — optional, defaults to `3000`

### Likely future environment variables

- `DATABASE_URL`
- `REDIS_URL`
- `MARKET_DATA_API_KEY`
- `MODEL_REGISTRY_BUCKET`
- `MODEL_REGISTRY_PREFIX`
- `DEFAULT_LOOKBACK_PERIOD`
- `DEFAULT_HIDDEN_REGIME_FORECAST_HORIZON`

---

## API setup checks

### Smoke test

```bash
curl http://localhost:3000/health
```

### Observable endpoint test

```bash
curl -X POST http://localhost:3000/api/v1/observable/analyze \
  -H 'content-type: application/json' \
  --data @examples/observable-request.json
```

### Hidden-regime v2 test

```bash
curl -X POST http://localhost:3000/api/v2/hidden-regime/analyze \
  -H 'content-type: application/json' \
  --data @examples/hidden-regime-v2-request.json
```

### Hidden-regime v2 schema check

```bash
curl http://localhost:3000/api/v2/hidden-regime/schema
```

---

## Database expectations

### Current implementation

No database is required. The service is stateless.

### Expected production database role

A real deployment should use Postgres for:

- user accounts / auth-linked identities
- saved analysis jobs
- uploaded portfolios or watchlists
- trained model metadata
- inference logs and audit trails
- deployment configuration
- stored feature snapshots

A reasonable first schema would include tables like:

- `users`
- `analysis_jobs`
- `market_series`
- `feature_snapshots`
- `model_versions`
- `inference_runs`

---

## Deployment setup

### Render

Recommended path for this repo in its current form.

#### Service type

- Web Service

#### Build/start

- Build command: `npm install`
- Start command: `npm start`

#### Environment

- Render supplies `PORT`
- no other env vars are required today

#### Health check

- `/health`

#### If Postgres is added later

Provision a Render Postgres instance and attach:

- `DATABASE_URL`

---

### Vercel

Vercel works best once the app is exposed as a function handler.

#### Current expectation

Add a small adapter such as:

- `api/index.js` or `api/v1/[...path].js`
- import `buildApp()`
- translate Vercel req/res into the same handler flow

#### Environment

- set `NODE_ENV=production`
- add `DATABASE_URL` later if persistence is introduced

#### Caveat

Long-running training or backfill jobs should not run inside Vercel request handlers. Those belong in background workers or external job infrastructure.

---

## Stubbed services to keep explicit

These are intentionally not hidden:

- historical market data service
- feature engineering pipeline / warehouse
- model registry
- persistent relational database
- background training/inference worker

---

## Suggested next setup tasks

1. Add `.env.example`
2. Add Postgres migrations
3. Add a market data provider client
4. Add a job runner for training/backtests
5. Add a Vercel adapter if serverless deploy is required
6. Add a formal OpenAPI spec if external consumers will integrate directly
