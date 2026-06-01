#!/usr/bin/env python3
"""
Fetch daily S&P 500 index volume from Yahoo Finance via yfinance and shape it for MySQL.

Install dependencies:
  python3 -m pip install yfinance pandas pymysql

Common dry run:
  python3 scripts/fetch_spx_volume_to_mysql.py --csv-out data/spx_volume.csv --dry-run

Update your existing spx_daily table:
  MYSQL_HOST=127.0.0.1 MYSQL_DATABASE=market_data MYSQL_USER=root MYSQL_PASSWORD=secret \
  python3 scripts/fetch_spx_volume_to_mysql.py

If your table has a symbol column:
  add --symbol-column symbol --symbol-value SPX
"""

from __future__ import annotations

import argparse
import csv
import os
import re
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path
from typing import Iterable


IDENTIFIER_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


@dataclass(frozen=True)
class VolumeRow:
    trade_date: str
    volume: int
    symbol: str


def main() -> int:
    args = parse_args()
    rows = fetch_volume_rows(args.ticker, args.start, args.end, args.symbol_value, args.keep_zero_volume)

    print(f"Fetched {len(rows)} volume rows for {args.ticker} from {args.start} to {args.end}.")
    if rows:
        print(f"Date range: {rows[0].trade_date} -> {rows[-1].trade_date}")

    if args.csv_out:
        write_csv(rows, Path(args.csv_out))
        print(f"Wrote CSV: {args.csv_out}")

    if args.table:
        if args.dry_run:
            print("Dry run enabled; skipping MySQL write.")
        else:
            write_mysql(rows, args)

    if not args.csv_out and not args.table:
        print("No --csv-out or --table supplied; fetched data only. Use --csv-out or --table to persist it.")

    return 0


def parse_args() -> argparse.Namespace:
    default_end = (date.today() + timedelta(days=1)).isoformat()
    parser = argparse.ArgumentParser(description="Fetch ^GSPC daily volume and shape it for MySQL.")
    parser.add_argument("--ticker", default="^GSPC", help="Yahoo Finance ticker. Default: ^GSPC.")
    parser.add_argument("--symbol-value", default="SPX", help="Symbol value to write when a symbol column is used.")
    parser.add_argument("--start", default="1928-01-01", help="Inclusive start date, YYYY-MM-DD.")
    parser.add_argument("--end", default=default_end, help="Exclusive end date, YYYY-MM-DD. Defaults to tomorrow.")
    parser.add_argument("--keep-zero-volume", action="store_true", help="Keep rows where provider volume is zero.")
    parser.add_argument("--csv-out", help="Optional CSV output path with columns: date,symbol,volume.")
    parser.add_argument("--dry-run", action="store_true", help="Fetch and optionally write CSV, but skip MySQL writes.")

    parser.add_argument("--table", default="spx_daily", help="MySQL table to update or upsert. Default: spx_daily.")
    parser.add_argument("--mysql-mode", choices=["update-existing", "upsert"], default="update-existing")
    parser.add_argument("--date-column", default="date", help="MySQL date column. Default: date.")
    parser.add_argument("--volume-column", default="volume", help="MySQL volume column. Default: volume.")
    parser.add_argument("--close-column", default="close", help="Existing close column used to skip non-trading rows. Default: close.")
    parser.add_argument("--symbol-column", help="Optional MySQL symbol column to include in WHERE/INSERT.")
    parser.add_argument(
        "--update-all-calendar-rows",
        action="store_true",
        help="Update matching dates even when the close column is NULL. By default, only rows with close IS NOT NULL are updated.",
    )
    parser.add_argument("--batch-size", type=int, default=1000, help="Rows per MySQL executemany batch.")

    parser.add_argument("--mysql-host", default=os.getenv("MYSQL_HOST", "127.0.0.1"))
    parser.add_argument("--mysql-port", type=int, default=int(os.getenv("MYSQL_PORT", "3306")))
    parser.add_argument("--mysql-database", default=os.getenv("MYSQL_DATABASE"))
    parser.add_argument("--mysql-user", default=os.getenv("MYSQL_USER"))
    parser.add_argument("--mysql-password", default=os.getenv("MYSQL_PASSWORD", ""))
    return parser.parse_args()


def fetch_volume_rows(ticker: str, start: str, end: str, symbol: str, keep_zero_volume: bool) -> list[VolumeRow]:
    try:
        import yfinance as yf
    except ImportError as exc:
        raise SystemExit("Missing dependency: run `python3 -m pip install yfinance pandas pymysql`.") from exc

    frame = yf.Ticker(ticker).history(
        start=start,
        end=end,
        interval="1d",
        auto_adjust=False,
        actions=False,
    )

    if frame.empty:
        raise SystemExit(f"No data returned for ticker {ticker}.")

    if "Volume" not in frame.columns:
        raise SystemExit(f"Provider response for {ticker} did not include a Volume column.")

    rows: list[VolumeRow] = []
    for timestamp, record in frame.iterrows():
        volume = int(record["Volume"] or 0)
        if volume == 0 and not keep_zero_volume:
            continue
        rows.append(
            VolumeRow(
                trade_date=timestamp.date().isoformat(),
                volume=volume,
                symbol=symbol,
            ),
        )

    if not rows:
        raise SystemExit("No non-zero volume rows returned. Retry with --keep-zero-volume if that is expected.")

    return rows


def write_csv(rows: Iterable[VolumeRow], output_path: Path) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=["date", "symbol", "volume"])
        writer.writeheader()
        for row in rows:
            writer.writerow({"date": row.trade_date, "symbol": row.symbol, "volume": row.volume})


def write_mysql(rows: list[VolumeRow], args: argparse.Namespace) -> None:
    try:
        import pymysql
    except ImportError as exc:
        raise SystemExit("Missing dependency: run `python3 -m pip install pymysql`.") from exc

    require_mysql_config(args)
    validate_identifier(args.table, "table")
    validate_identifier(args.date_column, "date-column")
    validate_identifier(args.volume_column, "volume-column")
    validate_identifier(args.close_column, "close-column")
    if args.symbol_column:
        validate_identifier(args.symbol_column, "symbol-column")

    connection = pymysql.connect(
        host=args.mysql_host,
        port=args.mysql_port,
        database=args.mysql_database,
        user=args.mysql_user,
        password=args.mysql_password,
        autocommit=False,
    )

    try:
        total_written = 0
        with connection.cursor() as cursor:
            for batch in chunked(rows, args.batch_size):
                sql, values = build_mysql_statement(batch, args)
                total_written += cursor.executemany(sql, values)
        connection.commit()
        print(f"MySQL write complete. Affected rows reported by driver: {total_written}.")
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def require_mysql_config(args: argparse.Namespace) -> None:
    missing = []
    if not args.mysql_database:
        missing.append("MYSQL_DATABASE or --mysql-database")
    if not args.mysql_user:
        missing.append("MYSQL_USER or --mysql-user")
    if missing:
        raise SystemExit("Missing MySQL config: " + ", ".join(missing))


def validate_identifier(value: str, label: str) -> None:
    if not IDENTIFIER_RE.match(value):
        raise SystemExit(f"Unsafe SQL identifier for {label}: {value!r}")


def build_mysql_statement(batch: list[VolumeRow], args: argparse.Namespace) -> tuple[str, list[tuple]]:
    table = quote_identifier(args.table)
    date_column = quote_identifier(args.date_column)
    volume_column = quote_identifier(args.volume_column)
    close_column = quote_identifier(args.close_column)
    trading_row_filter = "" if args.update_all_calendar_rows else f" AND {close_column} IS NOT NULL"

    if args.mysql_mode == "update-existing":
        if args.symbol_column:
            symbol_column = quote_identifier(args.symbol_column)
            sql = (
                f"UPDATE {table} SET {volume_column} = %s "
                f"WHERE {date_column} = %s AND {symbol_column} = %s{trading_row_filter}"
            )
            values = [(row.volume, row.trade_date, row.symbol) for row in batch]
        else:
            sql = f"UPDATE {table} SET {volume_column} = %s WHERE {date_column} = %s{trading_row_filter}"
            values = [(row.volume, row.trade_date) for row in batch]
        return sql, values

    if args.symbol_column:
        symbol_column = quote_identifier(args.symbol_column)
        sql = (
            f"INSERT INTO {table} ({date_column}, {symbol_column}, {volume_column}) "
            "VALUES (%s, %s, %s) "
            f"ON DUPLICATE KEY UPDATE {volume_column} = VALUES({volume_column})"
        )
        values = [(row.trade_date, row.symbol, row.volume) for row in batch]
    else:
        sql = (
            f"INSERT INTO {table} ({date_column}, {volume_column}) "
            "VALUES (%s, %s) "
            f"ON DUPLICATE KEY UPDATE {volume_column} = VALUES({volume_column})"
        )
        values = [(row.trade_date, row.volume) for row in batch]
    return sql, values


def quote_identifier(value: str) -> str:
    return f"`{value}`"


def chunked(rows: list[VolumeRow], size: int) -> Iterable[list[VolumeRow]]:
    if size <= 0:
        size = 1000
    for index in range(0, len(rows), size):
        yield rows[index : index + size]


if __name__ == "__main__":
    raise SystemExit(main())
