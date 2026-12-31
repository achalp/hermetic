import { describe, it, expect } from "vitest";
import type { WarehouseTableSchema } from "@/lib/contracts/warehouse-schema";
import { checkIdentifiers, checkJoinFanOut, extractTableRefs } from "@/lib/warehouse/sql-refs";
import { stripNoise } from "@/lib/warehouse/sql-guard";

const col = (name: string, type = "INT64") => ({ name, type, nullable: true });

const ORDERS: WarehouseTableSchema = {
  schema: "sales",
  name: "orders",
  columns: [
    col("id"),
    col("customer_id"),
    col("total", "NUMERIC"),
    col("created_at", "DATE"),
    col("tags", "Array(String)"),
    col("line_items", "ARRAY<STRUCT<sku STRING>>"),
  ],
  row_count_estimate: 1_000_000,
  primary_key: ["id"],
  foreign_keys: [{ column: "customer_id", references_table: "customers", references_column: "id" }],
};
const ITEMS: WarehouseTableSchema = {
  schema: "sales",
  name: "order_items",
  columns: [col("id"), col("order_id"), col("sku", "STRING"), col("qty"), col("price", "NUMERIC")],
  row_count_estimate: 5_000_000,
  primary_key: ["id"],
  foreign_keys: [{ column: "order_id", references_table: "orders", references_column: "id" }],
};
const CUSTOMERS: WarehouseTableSchema = {
  schema: "sales",
  name: "customers",
  columns: [col("id"), col("segment", "STRING"), col("address.city", "STRING")],
  row_count_estimate: 50_000,
  primary_key: ["id"],
};
const TABLES = [ORDERS, ITEMS, CUSTOMERS];

describe("extractTableRefs", () => {
  const keys = (sql: string) => extractTableRefs(stripNoise(sql)).map((r) => r.key);

  it("reads FROM/JOIN refs with aliases, qualified and backticked names", () => {
    const refs = extractTableRefs(
      stripNoise(
        "SELECT 1 FROM `proj.sales.orders` o JOIN sales.order_items AS i ON i.order_id = o.id"
      )
    );
    expect(refs.map((r) => [r.key, r.alias])).toEqual([
      ["orders", "o"],
      ["order_items", "i"],
    ]);
  });

  it("does not read a keyword as an alias, and keeps scanning after it", () => {
    expect(
      keys("SELECT * FROM orders JOIN customers ON orders.customer_id = customers.id")
    ).toEqual(["orders", "customers"]);
    const [r] = extractTableRefs(stripNoise("SELECT * FROM orders WHERE total > 1"));
    expect(r.alias).toBeUndefined();
  });

  it("skips FROM inside EXTRACT/SUBSTRING/TRIM, IS DISTINCT FROM, table functions and CTE names", () => {
    expect(
      keys(
        "WITH recent AS (SELECT * FROM orders) SELECT EXTRACT(YEAR FROM created_at), TRIM(BOTH ' ' FROM sku) " +
          "FROM recent r, UNNEST(r.tags) AS t WHERE a IS DISTINCT FROM b"
      )
    ).toEqual(["orders"]);
  });
});

describe("checkIdentifiers", () => {
  it("passes a query that uses only real tables and columns", () => {
    expect(
      checkIdentifiers(
        "SELECT c.segment, SUM(o.total) FROM sales.orders o JOIN customers c ON o.customer_id = c.id GROUP BY 1",
        TABLES
      )
    ).toBeNull();
  });

  it("names an unknown table with a close match", () => {
    const msg = checkIdentifiers("SELECT * FROM sales.order LIMIT 5", TABLES);
    expect(msg).toMatch(/table sales\.order does not exist/);
    expect(msg).toMatch(/did you mean orders/);
  });

  it("names an unknown qualified column with a close match", () => {
    const msg = checkIdentifiers("SELECT o.totl FROM orders o", TABLES);
    expect(msg).toMatch(/column o\.totl does not exist on table orders/);
    expect(msg).toMatch(/did you mean total/);
  });

  it("resolves a bare table name used as a qualifier", () => {
    expect(checkIdentifiers("SELECT orders.nope FROM orders", TABLES)).toMatch(/orders\.nope/);
  });

  it("does not misread a schema-qualified FROM as alias.column", () => {
    // A table named `sales` would otherwise make `sales.orders` a column check.
    const withSales = [...TABLES, { ...CUSTOMERS, name: "sales", columns: [col("x")] }];
    expect(checkIdentifiers("SELECT * FROM sales.orders", withSales)).toBeNull();
  });

  it("stays silent on what it cannot resolve", () => {
    for (const sql of [
      // derived table / CTE aliases
      "SELECT s.anything FROM (SELECT * FROM orders) s",
      "WITH x AS (SELECT * FROM orders) SELECT x.whatever FROM x",
      // double-quoted identifiers are blanked by stripNoise
      'SELECT "o"."Weird Col" FROM orders o',
      // pseudo-columns and system catalogs
      "SELECT o._PARTITIONTIME FROM orders o",
      "SELECT * FROM `region-us`.INFORMATION_SCHEMA.JOBS",
      "SELECT * FROM system.parts",
      // BigQuery wildcard tables
      "SELECT * FROM `proj.ds.events_*`",
      // nested field on a flattened RECORD column
      "SELECT c.address.city FROM customers c",
      // a function call that looks qualified
      "SELECT SAFE.PARSE_DATE('%Y', o.created_at) FROM orders o",
      // ClickHouse ARRAY JOIN and BigQuery correlated array joins
      "SELECT sku FROM orders ARRAY JOIN tags AS tag",
      "SELECT item FROM orders o LEFT ARRAY JOIN o.tags AS item",
      "SELECT item.sku FROM orders o JOIN o.line_items AS item",
      // an alias bound to two different tables
      "SELECT t.qty FROM orders t UNION ALL SELECT t.qty FROM order_items t",
    ]) {
      expect(checkIdentifiers(sql, TABLES), sql).toBeNull();
    }
  });

  it("matches identifiers case-insensitively (Snowflake upper-cases introspection)", () => {
    const upper = TABLES.map((t) => ({
      ...t,
      name: t.name.toUpperCase(),
      columns: t.columns.map((c) => ({ ...c, name: c.name.toUpperCase() })),
    }));
    expect(checkIdentifiers("select o.total from orders o", upper)).toBeNull();
  });

  it("is a no-op without a schema", () => {
    expect(checkIdentifiers("SELECT * FROM anything", [])).toBeNull();
  });
});

describe("checkJoinFanOut", () => {
  it("flags SUM over the one side of a one-to-many join", () => {
    const msg = checkJoinFanOut(
      "SELECT o.created_at, SUM(o.total) FROM orders o JOIN order_items i ON i.order_id = o.id GROUP BY 1",
      TABLES
    );
    expect(msg).toMatch(/SUM\(o\.total\).*one-to-many/);
    expect(msg).toMatch(/Aggregate order_items to the orders grain/);
  });

  it("flags either ON operand order and AVG", () => {
    expect(
      checkJoinFanOut(
        "SELECT AVG(o.total) FROM order_items i JOIN orders o ON o.id = i.order_id",
        TABLES
      )
    ).toMatch(/AVG\(o\.total\)/);
  });

  it("does not flag a SUM over the many side, a many-to-one join, or SUM(DISTINCT)", () => {
    for (const sql of [
      "SELECT SUM(i.price) FROM orders o JOIN order_items i ON i.order_id = o.id",
      // orders → customers is many-to-one: orders rows are not multiplied
      "SELECT c.segment, SUM(o.total) FROM orders o JOIN customers c ON o.customer_id = c.id GROUP BY 1",
      "SELECT SUM(DISTINCT o.total) FROM orders o JOIN order_items i ON i.order_id = o.id",
    ]) {
      expect(checkJoinFanOut(sql, TABLES), sql).toBeNull();
    }
  });

  it("does not flag when the many side was pre-aggregated in a subquery", () => {
    expect(
      checkJoinFanOut(
        "SELECT SUM(o.total), SUM(x.n) FROM orders o JOIN " +
          "(SELECT order_id, COUNT(*) n FROM order_items GROUP BY order_id) x ON x.order_id = o.id",
        TABLES
      )
    ).toBeNull();
  });

  it("only compares a SUM with the joins of its own SELECT", () => {
    expect(
      checkJoinFanOut(
        "SELECT (SELECT SUM(o2.total) FROM orders o2) AS t, COUNT(*) FROM orders o JOIN order_items i ON i.order_id = o.id",
        TABLES
      )
    ).toBeNull();
  });

  it("is silent without key metadata", () => {
    const bare = TABLES.map((t) => ({ ...t, primary_key: undefined, foreign_keys: undefined }));
    expect(
      checkJoinFanOut(
        "SELECT SUM(o.total) FROM orders o JOIN order_items i ON i.order_id = o.id",
        bare
      )
    ).toBeNull();
  });
});
