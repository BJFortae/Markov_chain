export function normalizeRow(row) {
  const total = row.reduce((sum, value) => sum + value, 0);
  if (total === 0) {
    return row.map(() => 0);
  }
  return row.map((value) => value / total);
}

export function matrixMultiply(left, right) {
  return left.map((row) =>
    right[0].map((_, columnIndex) =>
      row.reduce((sum, value, rowIndex) => sum + value * right[rowIndex][columnIndex], 0),
    ),
  );
}

export function matrixPower(matrix, exponent) {
  if (exponent < 1) {
    throw new Error('Exponent must be >= 1');
  }

  let result = matrix;
  for (let i = 1; i < exponent; i += 1) {
    result = matrixMultiply(result, matrix);
  }
  return result;
}

export function vectorMatrixMultiply(vector, matrix) {
  return matrix[0].map((_, columnIndex) =>
    vector.reduce((sum, value, rowIndex) => sum + value * matrix[rowIndex][columnIndex], 0),
  );
}

export function stationaryDistribution(matrix, iterations = 128) {
  let distribution = Array(matrix.length).fill(1 / matrix.length);
  for (let i = 0; i < iterations; i += 1) {
    distribution = vectorMatrixMultiply(distribution, matrix);
  }
  return distribution;
}

export function argMax(values) {
  return values.reduce(
    (best, value, index) => (value > best.value ? { index, value } : best),
    { index: 0, value: values[0] ?? Number.NEGATIVE_INFINITY },
  ).index;
}
