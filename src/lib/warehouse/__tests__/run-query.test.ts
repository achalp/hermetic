import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/sqlgen/materialization-scope", () => ({ pickMaterializationScope: vi.fn() }));
vi.mock("@/lib/sqlgen/sql-generation", () => ({ generateSQLWithRepair: vi.fn() }));

import { runWarehouseQuery, scanWindowHint } from "@/lib/warehouse/run-query";
import { pickMaterializationScope } from "@/lib/sqlgen/materialization-scope";
import { generateSQLWithRepair } from "@/lib/sqlgen/sql-generation";

const mockedScope = vi.mocked(pickMaterializationScope);
const mockedRepair = vi.mocked(generateSQLWithRepair);

const TABLES = [{ schema: "default", name: "checks", columns: [], row_count_estimate: 1 }] as never;

beforeEach(() => {
  mockedScope.mockReset();
  mockedRepair.mockReset();
});

describe("scanWindowHint", () => {
  it("returns empty when the scope picker finds no primary table", async () => {
    mockedScope.mockResolvedValue(null);
    const hint = await scanWindowHint({
      question: "q",
      tables: TABLES,
      connector: { getScanSafeWindow: vi.fn() },
      scanRowBudget: 1_000_000,
    });
    expect(hint).toBe("");
  });

  it("returns empty when the connector can't size a window", async () => {
    mockedScope.mockResolvedValue({ table: "checks", dateColumn: "d" });
    const hint = await scanWindowHint({
      question: "q",
      tables: TABLES,
      connector: {}, // no getScanSafeWindow
      scanRowBudget: 1_000_000,
    });
    expect(hint).toBe("");
  });

  it("binds the window to the table it was sized for, naming the column + range", async () => {
    mockedScope.mockResolvedValue({ table: "checks", dateColumn: "d" });
    const getScanSafeWindow = vi.fn().mockResolvedValue({
      column: "_part",
      start: "2023-10-01",
      end: "2023-10-20",
      estimatedRows: 900000,
    });
    const hint = await scanWindowHint({
      question: "q",
      tables: TABLES,
      connector: { getScanSafeWindow },
      scanRowBudget: 1_000_000,
    });
    expect(getScanSafeWindow).toHaveBeenCalledWith("checks", "d", 1_000_000);
    expect(hint).toContain("`checks`");
    expect(hint).toContain("`_part`");
    expect(hint).toContain("2023-10-01");
    expect(hint).toContain("2023-10-20");
  });

  describe("a period the question names", () => {
    const win = {
      column: "event_date",
      start: "2026-12-16",
      end: "2027-01-01",
      estimatedRows: 99_000_000,
    };

    it("binds the query to the question's period, not the budget window (playground: 'last month')", async () => {
      // Regression: the budget window used to win, so "last month" (December)
      // was answered over Dec 16 – Jan 1.
      mockedScope.mockResolvedValue({
        table: "checks",
        dateColumn: "event_date",
        period: { start: "2026-12-01", end: "2026-12-31" },
      });
      const hint = await scanWindowHint({
        question: "top tickers last month",
        tables: TABLES,
        connector: { getScanSafeWindow: vi.fn().mockResolvedValue(win) },
        scanRowBudget: 100_000_000,
      });
      expect(hint).toContain(">= '2026-12-01' AND <= '2026-12-31'");
      expect(hint).not.toContain("SCAN BUDGET");
      expect(hint).not.toContain("2026-12-16");
      expect(hint).toMatch(/COST: that period is larger than the engine's scan budget/);
      expect(hint).toMatch(/analysis_scope/);
    });

    it("adds no cost note when the period sits inside the scan-safe window", async () => {
      mockedScope.mockResolvedValue({
        table: "checks",
        dateColumn: "event_date",
        period: { start: "2026-12-20", end: "2026-12-31" },
      });
      const hint = await scanWindowHint({
        question: "q",
        tables: TABLES,
        connector: { getScanSafeWindow: vi.fn().mockResolvedValue(win) },
        scanRowBudget: 100_000_000,
      });
      expect(hint).toContain("QUESTION PERIOD");
      expect(hint).not.toContain("COST");
    });

    it("still states the period when no window can be sized", async () => {
      mockedScope.mockResolvedValue({
        table: "checks",
        dateColumn: "event_date",
        period: { start: "2025-01-01", end: "2025-12-31" },
      });
      for (const connector of [{}, { getScanSafeWindow: vi.fn().mockResolvedValue(null) }]) {
        const hint = await scanWindowHint({
          question: "q",
          tables: TABLES,
          connector,
          scanRowBudget: 1,
        });
        expect(hint).toContain(">= '2025-01-01' AND <= '2025-12-31'");
      }
    });
  });

  it("never throws — a scope/metadata error yields no hint", async () => {
    mockedScope.mockRejectedValue(new Error("boom"));
    const hint = await scanWindowHint({
      question: "q",
      tables: TABLES,
      connector: { getScanSafeWindow: vi.fn() },
      scanRowBudget: 1_000_000,
    });
    expect(hint).toBe("");
  });
});

describe("runWarehouseQuery", () => {
  it("appends the scan-window hint to the question and returns the executed result", async () => {
    mockedScope.mockResolvedValue({ table: "checks", dateColumn: "d" });
    const getScanSafeWindow = vi
      .fn()
      .mockResolvedValue({ column: "d", start: "2023-10-01", end: "2023-10-20", estimatedRows: 1 });
    const executeSQL = vi.fn().mockResolvedValue("a,b\n1,2\n");
    // Simulate the repair wrapper: run the execute callback once and return.
    mockedRepair.mockImplementation(async ({ question, execute }) => {
      const result = await execute("SELECT 1");
      return { sql: "SELECT 1", result, _q: question } as never;
    });

    const out = await runWarehouseQuery({
      tables: TABLES,
      connector: { executeSQL, getScanSafeWindow } as never,
      warehouseType: "clickhouse",
      question: "Which checks fail most?",
      model: "m",
      scanRowBudget: 1_000_000,
    });

    expect(out.sql).toBe("SELECT 1");
    expect(out.csv).toBe("a,b\n1,2\n");
    expect(executeSQL).toHaveBeenCalled();
    // The question handed to SQL-gen includes both the user question and the bound window.
    const passedQuestion = mockedRepair.mock.calls[0][0].question;
    expect(passedQuestion).toContain("Which checks fail most?");
    expect(passedQuestion).toContain("SCAN BUDGET");
  });

  it("threads follow-up priorTurns through to SQL generation", async () => {
    mockedScope.mockResolvedValue(null); // no scan hint
    mockedRepair.mockResolvedValue({ sql: "SELECT 2", result: "a\n1\n" } as never);
    const priorTurns = [
      {
        question: "revenue last quarter?",
        analysisSummary: { resultKeys: {}, chartDataShapes: {} },
        specSummary: "",
        sql: "SELECT SUM(revenue) FROM orders",
      },
    ];

    await runWarehouseQuery({
      tables: TABLES,
      connector: { executeSQL: vi.fn() } as never,
      warehouseType: "clickhouse",
      question: "break that down by region",
      model: "m",
      scanRowBudget: 1_000_000,
      priorTurns,
    });

    expect(mockedRepair).toHaveBeenCalledWith(expect.objectContaining({ priorTurns }));
  });

  it("treats an empty result as a failure (so the repair loop can retry)", async () => {
    mockedScope.mockResolvedValue(null);
    const executeSQL = vi.fn().mockResolvedValue("   ");
    mockedRepair.mockImplementation(async ({ execute }) => {
      // The execute callback must throw on empty so generateSQLWithRepair repairs.
      await execute("SELECT 1");
      return { sql: "x", result: "" } as never;
    });
    await expect(
      runWarehouseQuery({
        tables: TABLES,
        connector: { executeSQL } as never,
        warehouseType: "clickhouse",
        question: "q",
        model: "m",
        scanRowBudget: 1_000_000,
      })
    ).rejects.toThrow(/no results/i);
  });
});
