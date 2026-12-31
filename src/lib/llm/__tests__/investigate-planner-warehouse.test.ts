import { describe, it, expect, vi } from "vitest";
import type { WarehouseTableSchema } from "@/lib/contracts/warehouse-schema";

const generateTextMock = vi.fn();
vi.mock("ai", () => ({ generateText: (...a: unknown[]) => generateTextMock(...a) }));
vi.mock("@/lib/llm/client", () => ({ getModel: () => ({}), cachedSystem: (s: string) => s }));

import {
  generatePlan,
  PLANNER_MAX_WAREHOUSE_COLUMNS,
  PLANNER_MAX_WAREHOUSE_TABLES,
} from "@/lib/llm/investigate-planner";

const table = (name: string, nCols: number): WarehouseTableSchema => ({
  schema: "app",
  name,
  columns: Array.from({ length: nCols }, (_, i) => ({
    name: `${name}_c${i}`,
    type: "INT64",
    nullable: true,
  })),
  row_count_estimate: 10,
});

async function plannerPrompt(tables: WarehouseTableSchema[]): Promise<string> {
  generateTextMock.mockReset();
  generateTextMock.mockResolvedValueOnce({ text: "{}" });
  await generatePlan("q", null, tables);
  return String((generateTextMock.mock.calls[0][0] as { prompt: string }).prompt);
}

describe("planner warehouse summary", () => {
  it("shows a table past the old 12-table cap, and columns past the old 12-column cap", async () => {
    // Regression: the planner used to see warehouse.slice(0, 12) with 12 columns
    // each, so the 13th table (and the 13th column) never reached it.
    const tables = Array.from({ length: 15 }, (_, i) => table(`t${i}`, 20));
    const prompt = await plannerPrompt(tables);
    expect(prompt).toContain("app.t14");
    expect(prompt).toContain("t0_c19");
    expect(prompt).toContain("Warehouse tables relevant to this question (15)");
  });

  it("bounds a full-schema fallback and says how much it left out", async () => {
    const tables = Array.from({ length: PLANNER_MAX_WAREHOUSE_TABLES + 5 }, (_, i) =>
      table(`t${i}`, PLANNER_MAX_WAREHOUSE_COLUMNS + 3)
    );
    const prompt = await plannerPrompt(tables);
    expect(prompt).toContain(`(${PLANNER_MAX_WAREHOUSE_TABLES} of ${tables.length} shown)`);
    expect(prompt).not.toContain(`app.t${PLANNER_MAX_WAREHOUSE_TABLES} `);
    expect(prompt).toContain("(+3 more)");
  });
});
