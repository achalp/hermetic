import { describe, it, expect, vi, beforeEach } from "vitest";
import type { WarehouseTableSchema } from "@/lib/contracts/warehouse-schema";

const generateTextMock = vi.fn();
vi.mock("ai", () => ({ generateText: (...a: unknown[]) => generateTextMock(...a) }));
vi.mock("@/lib/llm/client", () => ({ getModel: () => ({}), cachedSystem: (s: string) => s }));

import {
  selectTablesForQuestion,
  finalizeSelection,
  parseTableSelection,
  buildTableIndex,
  SELECT_MIN_TABLES,
  SELECT_HARD_CAP,
  SELECT_INDEX_MAX,
} from "@/lib/warehouse/select-tables";

const t = (
  name: string,
  cols: string[] = ["id"],
  extra: Partial<WarehouseTableSchema> = {}
): WarehouseTableSchema => ({
  schema: "app",
  name,
  columns: cols.map((c) => ({ name: c, type: "INT64", nullable: true })),
  row_count_estimate: 1000,
  ...extra,
});

const ORDERS = t("orders", ["id", "customer_id", "total", "created_at"], {
  foreign_keys: [{ column: "customer_id", references_table: "customers", references_column: "id" }],
});
const CUSTOMERS = t("customers", ["id", "segment", "region"]);
const FILLER = Array.from({ length: 40 }, (_, i) => t(`audit_log_${i}`, ["id", "event", "ts"]));
const BIG = [...FILLER.slice(0, 20), ORDERS, ...FILLER.slice(20), CUSTOMERS];

const reply = (text: string) => generateTextMock.mockResolvedValueOnce({ text });
const names = (ts: WarehouseTableSchema[]) => ts.map((x) => x.name);

beforeEach(() => generateTextMock.mockReset());

describe("selectTablesForQuestion", () => {
  it("keeps a small schema whole and makes no model call", async () => {
    const small = BIG.slice(0, SELECT_MIN_TABLES);
    const out = await selectTablesForQuestion({ tables: small, question: "q", model: "m" });
    expect(out).toEqual({ tables: small, selected: false, via: "full_schema" });
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("uses the model pick and widens it by one FK hop, in schema order", async () => {
    reply('{"tables": ["app.orders"]}');
    const out = await selectTablesForQuestion({
      tables: BIG,
      question: "revenue by segment",
      model: "m",
    });
    expect(out.via).toBe("model");
    expect(names(out.tables)).toEqual(["orders", "customers"]);
  });

  it("falls back to keyword overlap when the model reply is unusable", async () => {
    reply("I think you want the orders table.");
    const out = await selectTablesForQuestion({
      tables: BIG,
      question: "average order total",
      model: "m",
    });
    expect(out.via).toBe("keyword_fallback");
    expect(names(out.tables)).toContain("orders");
  });

  it("keeps the FULL schema when neither model nor keywords find anything", async () => {
    generateTextMock.mockRejectedValueOnce(new Error("network"));
    const out = await selectTablesForQuestion({ tables: BIG, question: "zzz qqq", model: "m" });
    expect(out).toMatchObject({ selected: false, via: "full_schema_fallback" });
    expect(out.tables).toBe(BIG);
  });

  it("pre-ranks a very large schema so the index stays bounded", async () => {
    const huge = [...Array.from({ length: 300 }, (_, i) => t(`noise_${i}`)), ORDERS, CUSTOMERS];
    reply('{"tables": ["app.orders"]}');
    await selectTablesForQuestion({ tables: huge, question: "orders total", model: "m" });
    const prompt = String((generateTextMock.mock.calls[0][0] as { prompt: string }).prompt);
    expect(prompt.split("\n").filter((l) => l.startsWith("- ")).length).toBe(SELECT_INDEX_MAX);
    expect(prompt).toContain("app.orders");
  });
});

describe("finalizeSelection", () => {
  it("always includes tables named in the question and used by prior turns", () => {
    const out = finalizeSelection([], BIG, "compare audit_log_3 with audit log 7", [
      "SELECT * FROM app.audit_log_12 a JOIN orders o ON o.id = a.id",
    ]);
    expect(names(out)).toEqual(
      expect.arrayContaining(["audit_log_3", "audit_log_7", "audit_log_12", "orders", "customers"])
    );
  });

  it("caps the pick, and named tables survive the cap", () => {
    const many = FILLER.slice(0, 30);
    const out = finalizeSelection(many, BIG, "look at customers");
    expect(out.length).toBe(SELECT_HARD_CAP);
    expect(names(out)).toContain("customers");
  });
});

describe("parseTableSelection", () => {
  it("drops hallucinated names and resolves unambiguous bare names", () => {
    expect(
      names(parseTableSelection('{"tables":["orders","app.ghost","`app.customers`"]}', BIG))
    ).toEqual(["orders", "customers"]);
  });

  it("does not guess between two schemas' same-named tables", () => {
    const dup = [t("events"), { ...t("events"), schema: "staging" }];
    expect(parseTableSelection('{"tables":["events"]}', dup)).toEqual([]);
    expect(parseTableSelection('{"tables":["staging.events"]}', dup)).toEqual([dup[1]]);
  });
});

describe("buildTableIndex", () => {
  it("lists name, size, description and a bounded column list", () => {
    const wide = t(
      "wide",
      Array.from({ length: 45 }, (_, i) => `c${i}`),
      { description: "a  wide\n table" }
    );
    const line = buildTableIndex([wide]);
    expect(line).toMatch(/^- app\.wide \(~1,000 rows\): a wide table — columns: c0, c1/);
    expect(line).toContain("(+15 more)");
  });
});
