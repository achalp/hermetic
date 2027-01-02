import { describe, it, expect } from "vitest";
import type { WarehouseTableSchema } from "@/lib/contracts/warehouse-schema";
import { checkAggregateStateColumns } from "@/lib/warehouse/sql-refs";

// Real schemas and real generated SQL from the public ClickHouse playground
// (sql-clickhouse.clickhouse.com, 2027-01-02 live check of PR #274).
const tbl = (schema: string, name: string, cols: [string, string][]): WarehouseTableSchema => ({
  schema,
  name,
  columns: cols.map(([n, type]) => ({ name: n, type, nullable: false })),
  row_count_estimate: 1_000_000,
});

const TABLES = [
  tbl("bluesky", "likes_per_user", [
    ["did", "String"],
    ["likes", "SimpleAggregateFunction(sum, UInt64)"],
  ]),
  tbl("bluesky", "handle_per_user", [
    ["did", "String"],
    ["handle", "String"],
  ]),
  tbl("bluesky", "posts_per_language", [
    ["language", "LowCardinality(String)"],
    ["posts", "SimpleAggregateFunction(sum, UInt64)"],
  ]),
  tbl("bluesky", "events_per_hour_of_day", [
    ["event", "LowCardinality(String)"],
    ["hour_of_day", "UInt8"],
    ["count", "SimpleAggregateFunction(sum, UInt64)"],
  ]),
  tbl("stockhouse", "agg_stock_quotes_daily", [
    ["event_date", "Date"],
    ["sym", "LowCardinality(String)"],
    ["bid_state", "AggregateFunction(argMax, Float64, UInt64)"],
    ["ask_state", "AggregateFunction(argMax, Float64, UInt64)"],
  ]),
  tbl("stockhouse", "agg_stock_trades_daily", [
    ["event_date", "Date"],
    ["sym", "LowCardinality(String)"],
    ["volume_state", "AggregateFunction(sum, UInt64)"],
  ]),
];

describe("checkAggregateStateColumns", () => {
  it("flags a SimpleAggregateFunction column read without re-aggregating (playground: 2% under-count)", () => {
    const msg = checkAggregateStateColumns(
      `SELECT h.handle, l.likes
FROM likes_per_user AS l
INNER JOIN handle_per_user AS h ON h.did = l.did
ORDER BY l.likes DESC
LIMIT 10`,
      TABLES
    );
    expect(msg).toMatch(/l\.likes of likes_per_user is SimpleAggregateFunction\(sum, UInt64\)/);
    expect(msg).toMatch(/sum\(likes\) with GROUP BY/);
  });

  it("flags finalizeAggregation over unmerged AggregateFunction states (playground: 488 'days' in 5)", () => {
    const msg = checkAggregateStateColumns(
      `SELECT sym, avg(toFloat64(finalizeAggregation(ask_state)) - toFloat64(finalizeAggregation(bid_state))) AS avg_spread
FROM stockhouse.agg_stock_quotes_daily
WHERE event_date >= '2026-12-28' AND event_date <= '2027-01-01'
GROUP BY sym ORDER BY avg_spread DESC LIMIT 50`,
      TABLES
    );
    expect(msg).toMatch(/is AggregateFunction\(argMax, Float64, UInt64\)/);
    expect(msg).toMatch(/argMaxMerge\(/);
    expect(msg).toMatch(/finalizeAggregation\(\) finalizes each partial row/);
  });

  it("passes the correct reads the playground run generated", () => {
    for (const sql of [
      "SELECT language, sum(posts) AS total_posts FROM bluesky.posts_per_language GROUP BY language ORDER BY total_posts DESC LIMIT 50",
      "SELECT hour_of_day, event, sum(count) AS total_count FROM bluesky.events_per_hour_of_day GROUP BY hour_of_day, event ORDER BY hour_of_day, total_count DESC",
      "SELECT sym, sumMerge(volume_state) AS total_volume FROM stockhouse.agg_stock_trades_daily WHERE event_date >= '2026-12-01' GROUP BY sym ORDER BY total_volume DESC LIMIT 10",
      // the fixed form of the flagged likes query
      "SELECT h.handle, l.likes FROM (SELECT did, sum(likes) AS likes FROM likes_per_user GROUP BY did) l JOIN handle_per_user h ON h.did = l.did ORDER BY l.likes DESC LIMIT 10",
    ]) {
      expect(checkAggregateStateColumns(sql, TABLES), sql).toBeNull();
    }
  });

  it("accepts the aggregate anywhere up the call chain, FINAL, and state merges", () => {
    for (const sql of [
      "SELECT did, sum(toFloat64(likes)) FROM likes_per_user GROUP BY did",
      "SELECT did, likes FROM likes_per_user FINAL ORDER BY likes DESC",
      "SELECT sym, argMaxMerge(ask_state) - argMaxMerge(bid_state) FROM agg_stock_quotes_daily GROUP BY sym, event_date",
    ]) {
      expect(checkAggregateStateColumns(sql, TABLES), sql).toBeNull();
    }
  });

  it("flags the wrong aggregate and a WHERE on the partial value", () => {
    expect(
      checkAggregateStateColumns("SELECT did, max(likes) FROM likes_per_user GROUP BY did", TABLES)
    ).not.toBeNull();
    expect(
      checkAggregateStateColumns("SELECT did FROM likes_per_user WHERE likes > 1000", TABLES)
    ).not.toBeNull();
    expect(
      checkAggregateStateColumns(
        "SELECT sym, sumMerge(bid_state) FROM agg_stock_quotes_daily GROUP BY sym",
        TABLES
      )
    ).toMatch(/argMaxMerge/);
  });

  it("does not touch ordinary columns or other engines' types", () => {
    expect(
      checkAggregateStateColumns("SELECT handle FROM handle_per_user WHERE did = 'x'", TABLES)
    ).toBeNull();
  });
});
