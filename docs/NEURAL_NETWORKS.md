# Neural-Network Research Plan

Status:
Future-facing architecture notes only. This repo does not train or serve neural networks today.

## Why This Is Not Implemented In The Node API

The research links describe neural networks as conditional-expectation estimators over engineered market features. That is useful, but it belongs behind a training worker with numerical dependencies, persisted datasets, model registry metadata, and drift monitoring.

Adding an LSTM directly to the synchronous HTTP service would make the repo look more advanced while skipping the infrastructure that makes a market model credible.

## Intended Boundary

Keep the current Node service responsible for:
- validating request contracts
- deriving lightweight diagnostics
- exposing feature-shape guidance
- making model status explicit

Put future neural-network training in a separate worker responsible for:
- feature snapshots
- chronological train/validation/test splits
- walk-forward validation
- scaler fitting without leakage
- model artifact storage
- live monitoring and retraining triggers

## Feature Guidance

Prefer stationary or normalized inputs:
- multi-horizon log returns
- volatility ratios
- volatility-normalized momentum
- volume z-scores
- spread or funding z-scores
- VWAP deviation
- distance from rolling highs and lows
- implied-versus-realized volatility
- cross-asset or macro regime features

Avoid raw price levels as model inputs or targets unless they are transformed first.

## Target Guidance

Prefer targets that are more stable than raw next price:
- next-period direction
- forward log return
- z-scored forward return
- volatility-adjusted forward return
- regime transition label from an observable model

The first supported target should probably be next-period direction because it keeps evaluation and interpretation simple.

## Validation Requirements

Any future neural-network implementation should include:
- chronological train/validation/test periods
- walk-forward evaluation
- scalers fit only on each training window
- early stopping on validation loss
- separate trading metrics after model metrics
- transaction-cost-aware evaluation
- distribution-shift checks before deployment

## Runtime Requirements

Likely future dependencies:
- Python worker
- PyTorch or equivalent ML runtime
- Postgres for feature snapshots and runs
- object storage for model artifacts
- queue runner for training and backtests

## API Direction

The HTTP API should expose contracts before model fitting:
- `POST /api/v1/features/build`
- `POST /api/v1/models/neural-network/train` as async job creation
- `GET /api/v1/models/:id`
- `POST /api/v1/models/:id/infer`

Until that infrastructure exists, responses should continue to say neural inference is not implemented.
