const DEFAULT_CONFIG = {
  table: 'spx_daily',
  dateColumn: 'date',
  openColumn: 'open',
  highColumn: 'high',
  lowColumn: 'low',
  closeColumn: 'close',
  volumeColumn: 'volume',
  dailyReturnColumn: 'daily_return',
  defaultLimit: 500,
  maxLimit: 5000,
};

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function createMysqlMarketDataService(config = DEFAULT_CONFIG, mysqlClient = null) {
  const mergedConfig = { ...DEFAULT_CONFIG, ...config };

  return {
    getAssumptions() {
      return [
        'Reads local MySQL OHLCV rows and shapes them for existing analysis endpoints.',
        'Filters out rows where close is NULL by default so weekends and holidays are excluded.',
        'Does not fetch vendor data or mutate the database.',
        'Requires mysql2 only when the MySQL endpoint is called.',
      ];
    },

    async prepare(payload = {}) {
      const request = normalizeRequest(payload, mergedConfig);
      const rows = (await readRows(request, mysqlClient)).toReversed();
      const observations = buildHiddenRegimeObservations(rows, request.featureWindow);

      return {
        model: 'mysql-market-data-prepare',
        source: 'mysql',
        config: {
          table: request.table,
          startDate: request.startDate,
          endDate: request.endDate,
          limit: request.limit,
          includeNullClose: request.includeNullClose,
          featureWindow: request.featureWindow,
        },
        rowCount: rows.length,
        range: {
          start: rows[0]?.date ?? null,
          end: rows.at(-1)?.date ?? null,
        },
        prices: rows.map((row) => row.close),
        volume: rows.map((row) => row.volume),
        ohlcv: rows,
        payloads: {
          observable: {
            prices: rows.map((row) => row.close),
          },
          timeSeriesDiagnostics: {
            prices: rows.map((row) => row.close),
            volume: rows.map((row) => row.volume),
          },
          hiddenRegimeV2: {
            observations,
            modelConfig: {
              expectedFeatures: [
                'return_1',
                `return_${request.featureWindow}`,
                'logReturn_1',
                `rollingVolatility_${request.featureWindow}`,
                `volumeZScore_${request.featureWindow}`,
              ],
            },
          },
        },
        assumptions: this.getAssumptions(),
      };
    },
  };
}

function normalizeRequest(payload, config) {
  const table = String(payload.table ?? config.table);
  const dateColumn = String(payload.columns?.date ?? config.dateColumn);
  const openColumn = String(payload.columns?.open ?? config.openColumn);
  const highColumn = String(payload.columns?.high ?? config.highColumn);
  const lowColumn = String(payload.columns?.low ?? config.lowColumn);
  const closeColumn = String(payload.columns?.close ?? config.closeColumn);
  const volumeColumn = String(payload.columns?.volume ?? config.volumeColumn);
  const dailyReturnColumn = String(payload.columns?.dailyReturn ?? config.dailyReturnColumn);

  [table, dateColumn, openColumn, highColumn, lowColumn, closeColumn, volumeColumn, dailyReturnColumn].forEach(
    validateIdentifier,
  );

  return {
    table,
    columns: {
      date: dateColumn,
      open: openColumn,
      high: highColumn,
      low: lowColumn,
      close: closeColumn,
      volume: volumeColumn,
      dailyReturn: dailyReturnColumn,
    },
    startDate: payload.startDate ? String(payload.startDate) : null,
    endDate: payload.endDate ? String(payload.endDate) : null,
    limit: clampPositiveInteger(payload.limit, config.defaultLimit, config.maxLimit),
    includeNullClose: Boolean(payload.includeNullClose),
    featureWindow: clampPositiveInteger(payload.featureWindow, 20, 252),
  };
}

async function readRows(request, mysqlClient = null) {
  const mysql = mysqlClient ?? (await importMysql());
  const pool = mysql.createPool({
    host: process.env.MYSQL_HOST ?? '127.0.0.1',
    port: Number(process.env.MYSQL_PORT ?? 3306),
    database: process.env.MYSQL_DATABASE,
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD ?? '',
    waitForConnections: true,
    connectionLimit: 4,
  });

  if (!process.env.MYSQL_DATABASE || !process.env.MYSQL_USER) {
    await pool.end();
    const error = new Error('MYSQL_DATABASE and MYSQL_USER must be configured to use MySQL market data');
    error.statusCode = 500;
    throw error;
  }

  const { sql, params } = buildSelectSql(request);
  try {
    const [rows] = await pool.query(sql, params);
    return rows.map(normalizeRow).filter((row) => request.includeNullClose || Number.isFinite(row.close));
  } finally {
    await pool.end();
  }
}

async function importMysql() {
  try {
    return await import('mysql2/promise');
  } catch {
    const error = new Error('Missing dependency mysql2. Install with `npm install mysql2` to use MySQL market data.');
    error.statusCode = 500;
    throw error;
  }
}

export function buildSelectSql(request) {
  const columns = request.columns;
  const where = [];
  const params = [];

  if (!request.includeNullClose) {
    where.push(`${quoteIdentifier(columns.close)} IS NOT NULL`);
  }
  if (request.startDate) {
    where.push(`${quoteIdentifier(columns.date)} >= ?`);
    params.push(request.startDate);
  }
  if (request.endDate) {
    where.push(`${quoteIdentifier(columns.date)} <= ?`);
    params.push(request.endDate);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  return {
    sql: `
      SELECT
        ${quoteIdentifier(columns.date)} AS date,
        ${quoteIdentifier(columns.open)} AS open,
        ${quoteIdentifier(columns.high)} AS high,
        ${quoteIdentifier(columns.low)} AS low,
        ${quoteIdentifier(columns.close)} AS close,
        ${quoteIdentifier(columns.volume)} AS volume,
        ${quoteIdentifier(columns.dailyReturn)} AS daily_return
      FROM ${quoteIdentifier(request.table)}
      ${whereSql}
      ORDER BY ${quoteIdentifier(columns.date)} DESC
      LIMIT ${request.limit}
    `,
    params,
  };
}

function normalizeRow(row) {
  return {
    date: toDateString(row.date),
    open: nullableNumber(row.open),
    high: nullableNumber(row.high),
    low: nullableNumber(row.low),
    close: nullableNumber(row.close),
    volume: nullableNumber(row.volume),
    dailyReturn: nullableNumber(row.daily_return),
  };
}

function buildHiddenRegimeObservations(rows, featureWindow) {
  return rows
    .map((row, index) => {
      const previous = rows[index - 1];
      if (!previous || !Number.isFinite(row.close) || !Number.isFinite(previous.close)) {
        return null;
      }

      const trailing = rows.slice(Math.max(0, index + 1 - featureWindow), index + 1);
      const returns = trailing
        .map((value, trailingIndex) => {
          const previousTrailing = trailing[trailingIndex - 1];
          if (!previousTrailing || !Number.isFinite(value.close) || !Number.isFinite(previousTrailing.close)) {
            return null;
          }
          return Math.log(value.close / previousTrailing.close);
        })
        .filter(Number.isFinite);

      return {
        timestamp: `${row.date}T00:00:00Z`,
        features: {
          return_1: round(row.close / previous.close - 1),
          [`return_${featureWindow}`]: round(windowReturn(trailing)),
          logReturn_1: round(Math.log(row.close / previous.close)),
          [`rollingVolatility_${featureWindow}`]: round(standardDeviation(returns)),
          [`volumeZScore_${featureWindow}`]: round(volumeZScore(trailing, row.volume)),
        },
        metadata: {
          source: 'mysql',
          date: row.date,
        },
      };
    })
    .filter(Boolean);
}

function windowReturn(rows) {
  const first = rows[0];
  const last = rows.at(-1);
  if (!first || !last || !Number.isFinite(first.close) || !Number.isFinite(last.close)) {
    return 0;
  }
  return last.close / first.close - 1;
}

function volumeZScore(rows, latestVolume) {
  const volumes = rows.map((row) => row.volume).filter(Number.isFinite);
  if (!Number.isFinite(latestVolume) || volumes.length < 2) {
    return 0;
  }
  const stdDev = standardDeviation(volumes);
  return stdDev === 0 ? 0 : (latestVolume - mean(volumes)) / stdDev;
}

function mean(values) {
  if (values.length === 0) {
    return 0;
  }
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function standardDeviation(values) {
  if (values.length < 2) {
    return 0;
  }
  const average = mean(values);
  const variance = values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function clampPositiveInteger(value, fallback, maximum) {
  const numericValue = Number(value);
  if (!Number.isInteger(numericValue) || numericValue <= 0) {
    return fallback;
  }
  return Math.min(numericValue, maximum);
}

function nullableNumber(value) {
  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? numericValue : null;
}

function toDateString(value) {
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  return String(value).slice(0, 10);
}

function validateIdentifier(value) {
  if (!IDENTIFIER_RE.test(value)) {
    const error = new Error(`Unsafe SQL identifier: ${value}`);
    error.statusCode = 400;
    throw error;
  }
}

function quoteIdentifier(value) {
  return `\`${value}\``;
}

function round(value) {
  return Number.isFinite(value) ? Number(value.toFixed(8)) : 0;
}
