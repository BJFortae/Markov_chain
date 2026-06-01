export function validatePositiveSeries(values, name = 'prices', minLength = 3) {
  if (!Array.isArray(values) || values.length < minLength) {
    const error = new Error(`${name} must contain at least ${minLength} numeric observations`);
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

export function difference(values, order = 1) {
  let result = [...values];
  for (let step = 0; step < order; step += 1) {
    result = result.slice(1).map((value, index) => value - result[index]);
  }
  return result;
}

export function logReturns(prices) {
  return prices.slice(1).map((price, index) => Math.log(price / prices[index]));
}

export function mean(values) {
  if (values.length === 0) {
    return 0;
  }
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function variance(values) {
  if (values.length < 2) {
    return 0;
  }
  const average = mean(values);
  return values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1);
}

export function standardDeviation(values) {
  return Math.sqrt(Math.max(0, variance(values)));
}

export function ols(x, y) {
  const xtx = Array.from({ length: x[0].length }, () => Array(x[0].length).fill(0));
  const xty = Array(x[0].length).fill(0);

  for (let rowIndex = 0; rowIndex < x.length; rowIndex += 1) {
    for (let col = 0; col < x[rowIndex].length; col += 1) {
      xty[col] += x[rowIndex][col] * y[rowIndex];
      for (let inner = 0; inner < x[rowIndex].length; inner += 1) {
        xtx[col][inner] += x[rowIndex][col] * x[rowIndex][inner];
      }
    }
  }

  const inverse = invert(xtx);
  const coefficients = multiplyMatrixVector(inverse, xty);
  const residuals = y.map((value, index) => value - dot(x[index], coefficients));
  const degreesOfFreedom = Math.max(1, y.length - coefficients.length);
  const sigma2 = residuals.reduce((sum, value) => sum + value * value, 0) / degreesOfFreedom;
  const standardErrors = inverse.map((row, index) => Math.sqrt(Math.max(0, row[index] * sigma2)));

  return {
    coefficients,
    residuals,
    standardErrors,
    fitted: y.map((_, index) => dot(x[index], coefficients)),
    sigma2,
  };
}

export function dot(left, right) {
  return left.reduce((sum, value, index) => sum + value * right[index], 0);
}

export function round(value, digits = 6) {
  return Number.isFinite(value) ? Number(value.toFixed(digits)) : 0;
}

function multiplyMatrixVector(matrix, vector) {
  return matrix.map((row) => dot(row, vector));
}

function invert(matrix) {
  const size = matrix.length;
  const augmented = matrix.map((row, index) => [
    ...row.map((value, col) => value + (index === col ? 1e-10 : 0)),
    ...Array.from({ length: size }, (_, col) => (col === index ? 1 : 0)),
  ]);

  for (let pivot = 0; pivot < size; pivot += 1) {
    let pivotRow = pivot;
    for (let row = pivot + 1; row < size; row += 1) {
      if (Math.abs(augmented[row][pivot]) > Math.abs(augmented[pivotRow][pivot])) {
        pivotRow = row;
      }
    }
    [augmented[pivot], augmented[pivotRow]] = [augmented[pivotRow], augmented[pivot]];

    const pivotValue = augmented[pivot][pivot] || 1e-10;
    for (let col = 0; col < size * 2; col += 1) {
      augmented[pivot][col] /= pivotValue;
    }

    for (let row = 0; row < size; row += 1) {
      if (row === pivot) {
        continue;
      }
      const factor = augmented[row][pivot];
      for (let col = 0; col < size * 2; col += 1) {
        augmented[row][col] -= factor * augmented[pivot][col];
      }
    }
  }

  return augmented.map((row) => row.slice(size));
}
