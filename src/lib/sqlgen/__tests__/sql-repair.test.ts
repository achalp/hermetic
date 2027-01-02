import { describe, it, expect, vi, beforeEach } from "vitest";
import type { WarehouseTableSchema } from "@/lib/contracts/warehouse-schema";

// Mock the LLM layer: generateText returns the next queued SQL string.
const generateTextMock = vi.fn();
vi.mock("ai", () => ({
  generateText: (...args: unknown[]) => generateTextMock(...args),
}));
vi.mock("@/lib/llm/client", () => ({
  getModel: () => ({}),
  cachedSystem: (s: string) => s,
  cachedText: (s: string) => ({ type: "text", text: s }),
  getActiveProvider: () => "anthropic",
}));

import { generateSQLWithRepair } from "@/lib/sqlgen/sql-generation";

const TABLES: WarehouseTableSchema[] = [
  {
    name: "posts",
    schema: "public",
    columns: [{ name: "id", type: "int", nullable: false }],
    row_count_estimate: 100,
  } as WarehouseTableSchema,
  // The tables the queued queries name, so the pre-execution identifier check
  // (sql-refs.ts) sees a schema-valid query and stays out of these tests.
  ...["t", "menu", "huge"].map(
    (name) =>
      ({
        name,
        schema: "public",
        columns: [{ name: "id", type: "int", nullable: false }],
        row_count_estimate: 100,
      }) as WarehouseTableSchema
  ),
];

function queueSQL(...sqls: string[]) {
  generateTextMock.mockReset();
  for (const sql of sqls) generateTextMock.mockResolvedValueOnce({ text: sql });
}

describe("generateSQLWithRepair", () => {
  beforeEach(() => generateTextMock.mockReset());

  it("strips a readonly-forbidden ClickHouse SETTINGS clause (read-limit knobs)", async () => {
    queueSQL("SELECT * FROM t LIMIT 10 SETTINGS max_rows_to_read=50000000000");
    const execute = vi.fn().mockResolvedValue("col\n1");
    const out = await generateSQLWithRepair({
      tables: TABLES,
      question: "q",
      warehouseType: "clickhouse",
      execute,
    });
    expect(out.sql).toBe("SELECT * FROM t LIMIT 10");
    expect(out.sql).not.toMatch(/SETTINGS/i);
  });

  it("keeps a SETTINGS clause that doesn't touch read limits", async () => {
    queueSQL("SELECT * FROM t SETTINGS join_use_nulls = 1");
    const execute = vi.fn().mockResolvedValue("col\n1");
    const out = await generateSQLWithRepair({
      tables: TABLES,
      question: "q",
      warehouseType: "clickhouse",
      execute,
    });
    expect(out.sql).toContain("SETTINGS join_use_nulls = 1");
  });

  it("returns immediately when the first query executes", async () => {
    queueSQL("SELECT 1");
    const execute = vi.fn().mockResolvedValue("col\n1");
    const out = await generateSQLWithRepair({
      tables: TABLES,
      question: "q",
      warehouseType: "postgresql",
      execute,
    });
    expect(out.sql).toBe("SELECT 1");
    expect(out.result).toBe("col\n1");
    expect(execute).toHaveBeenCalledTimes(1);
    expect(generateTextMock).toHaveBeenCalledTimes(1); // no repair
  });

  it("repairs once when the first query fails, then succeeds", async () => {
    queueSQL("SELECT bad", "SELECT good");
    const execute = vi
      .fn()
      .mockRejectedValueOnce(new Error("column bad is neither grouped nor aggregated"))
      .mockResolvedValueOnce("col\n1");
    const phases: string[] = [];
    const out = await generateSQLWithRepair({
      tables: TABLES,
      question: "q",
      warehouseType: "bigquery",
      execute,
      onAttempt: (_a, phase) => phases.push(phase),
    });
    expect(out.sql).toBe("SELECT good");
    expect(execute).toHaveBeenCalledTimes(2);
    // 1 initial generate + 1 repair
    expect(generateTextMock).toHaveBeenCalledTimes(2);
    expect(phases).toContain("repairing");
    // The repair carries the engine error + failed SQL in the uncached tail
    // (after the cached schema block), so it reuses the warm [system][schema]
    // cache from generation instead of re-sending the schema.
    const repairCall = generateTextMock.mock.calls[1][0] as {
      messages: { content: { text?: string }[] }[];
    };
    const tail = repairCall.messages[0].content.map((c) => c.text ?? "").join("");
    expect(tail).toContain("neither grouped nor aggregated");
    expect(tail).toContain("SELECT bad");
  });

  it("repair reuses generation's [system][schema] cache prefix verbatim", async () => {
    queueSQL("SELECT bad", "SELECT good");
    const execute = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce("ok");
    await generateSQLWithRepair({
      tables: TABLES,
      question: "q",
      warehouseType: "bigquery",
      execute,
    });

    type Call = {
      system: string;
      messages: { content: { type: string; text?: string }[] }[];
    };
    const gen = generateTextMock.mock.calls[0][0] as Call;
    const repair = generateTextMock.mock.calls[1][0] as Call;
    // Same system prompt and same (first) cached schema block → the API matches
    // the prefix and the repair READS the warm cache instead of re-sending it.
    expect(repair.system).toBe(gen.system);
    expect(repair.messages[0].content[0]).toEqual(gen.messages[0].content[0]);
  });

  it("terminal error names the repair attempts and excerpts the failing fragment", async () => {
    // Run eb79b66d: two paid repairs, then a bare "Syntax error: failed at
    // position 648" surfaced — reading as "no repair ran" and pointing at
    // an offset nobody can dereference.
    const sql = `SELECT decade, medianExact(price) FROM menu GROUP BY decade ORDER BY BADTOKEN`;
    queueSQL(sql, sql, sql); // initial + 2 repairs, all the same broken query
    const pos = sql.indexOf("BADTOKEN") + 1; // engine positions are 1-based
    const execute = vi.fn().mockRejectedValue(new Error(`Syntax error: failed at position ${pos}`));
    await expect(
      generateSQLWithRepair({
        tables: TABLES,
        question: "q",
        warehouseType: "clickhouse",
        execute,
      })
    ).rejects.toThrow(/after 2 repair attempts[\s\S]*⟨HERE⟩BADTOKEN/);
    expect(execute).toHaveBeenCalledTimes(3);
    // The repair prompt itself received the annotated fragment, not just
    // the bare offset — the model repairs what it can see.
    const repairCall = generateTextMock.mock.calls[1][0] as {
      messages?: Array<{ content: unknown }>;
      prompt?: string;
    };
    const repairText = JSON.stringify(repairCall);
    expect(repairText).toContain("⟨HERE⟩BADTOKEN");
  });

  it("bails immediately on a resource-limit error when bailOnResourceError is set (no repair)", async () => {
    queueSQL("SELECT * FROM huge");
    const execute = vi.fn().mockRejectedValue(new Error("Timeout error."));
    await expect(
      generateSQLWithRepair({
        tables: TABLES,
        question: "q",
        warehouseType: "clickhouse",
        execute,
        bailOnResourceError: true,
      })
    ).rejects.toThrow("Timeout error");
    expect(execute).toHaveBeenCalledTimes(1); // no repair attempts
    expect(generateTextMock).toHaveBeenCalledTimes(1); // only the initial generate
  });

  it("bails on a connectivity error WITHOUT the flag — regenerating SQL can't fix a dead network", async () => {
    // The BigQuery-path failure: the driver's own retries give up, our loop
    // must not then burn repair attempts re-running on a dropped connection.
    queueSQL("SELECT * FROM t");
    const execute = vi
      .fn()
      .mockRejectedValue(new Error("Failed after 3 attempts. Last error: Cannot connect to API: "));
    await expect(
      generateSQLWithRepair({
        tables: TABLES,
        question: "q",
        warehouseType: "bigquery",
        execute,
        // deliberately NO bailOnResourceError — connectivity bails unconditionally
      })
    ).rejects.toThrow(/Lost the network connection to the bigquery API/i);
    expect(execute).toHaveBeenCalledTimes(1); // no re-run
    expect(generateTextMock).toHaveBeenCalledTimes(1); // no repair regenerate
  });

  it("still repairs a LOGIC error even when bailOnResourceError is set", async () => {
    queueSQL("SELECT bad", "SELECT good");
    const execute = vi
      .fn()
      .mockRejectedValueOnce(new Error("column foo is neither grouped nor aggregated"))
      .mockResolvedValueOnce("col\n1");
    const out = await generateSQLWithRepair({
      tables: TABLES,
      question: "q",
      warehouseType: "clickhouse",
      execute,
      bailOnResourceError: true,
    });
    expect(out.sql).toBe("SELECT good");
    expect(generateTextMock).toHaveBeenCalledTimes(2); // initial + 1 repair
  });

  it("throws the last error after exhausting repairs", async () => {
    queueSQL("SELECT q0", "SELECT q1", "SELECT q2"); // initial + 2 repairs (valid SQL shape)
    const execute = vi.fn().mockRejectedValue(new Error("syntax error"));
    await expect(
      generateSQLWithRepair({
        tables: TABLES,
        question: "q",
        warehouseType: "postgresql",
        execute,
        maxRepairs: 2,
      })
    ).rejects.toThrow("syntax error");
    expect(execute).toHaveBeenCalledTimes(3); // initial + 2 repairs
  });

  it("treats an empty result as a failure the repair loop can recover from", async () => {
    queueSQL("SELECT empty", "SELECT full");
    const execute = vi
      .fn()
      .mockImplementationOnce(async () => {
        throw new Error("no rows");
      })
      .mockResolvedValueOnce("col\n1");
    const out = await generateSQLWithRepair({
      tables: TABLES,
      question: "q",
      warehouseType: "postgresql",
      execute,
    });
    expect(out.sql).toBe("SELECT full");
  });

  describe("advisory pre-execution checks (identifiers, fan-out)", () => {
    const repairPrompt = (call: number): string =>
      JSON.stringify(generateTextMock.mock.calls[call]?.[0] ?? "");

    it("repairs an unknown column BEFORE the warehouse sees the query", async () => {
      queueSQL("SELECT p.nope FROM posts p", "SELECT p.id FROM posts p");
      const execute = vi.fn().mockResolvedValue("id\n1");
      const out = await generateSQLWithRepair({
        tables: TABLES,
        question: "q",
        warehouseType: "bigquery",
        execute,
      });
      expect(out.sql).toBe("SELECT p.id FROM posts p");
      expect(execute).toHaveBeenCalledTimes(1);
      expect(execute).toHaveBeenCalledWith("SELECT p.id FROM posts p");
      expect(repairPrompt(1)).toMatch(/column p\.nope does not exist on table posts/);
    });

    it("validates against schemaTables, not only the tables the model was shown", async () => {
      queueSQL("SELECT * FROM t");
      const execute = vi.fn().mockResolvedValue("id\n1");
      await generateSQLWithRepair({
        tables: [TABLES[0]], // shown: posts only
        schemaTables: TABLES, // t exists in the full schema
        question: "q",
        warehouseType: "postgresql",
        execute,
      });
      expect(generateTextMock).toHaveBeenCalledTimes(1); // no repair
      expect(execute).toHaveBeenCalledWith("SELECT * FROM t");
    });

    it("gives a check that keeps firing ONE repair, then lets the engine decide", async () => {
      // The model insists the table exists (e.g. a real view introspection missed).
      queueSQL("SELECT * FROM missing_view", "SELECT * FROM missing_view");
      const execute = vi.fn().mockResolvedValue("id\n1");
      const out = await generateSQLWithRepair({
        tables: TABLES,
        question: "q",
        warehouseType: "postgresql",
        execute,
      });
      expect(out.sql).toBe("SELECT * FROM missing_view");
      expect(generateTextMock).toHaveBeenCalledTimes(2);
      expect(execute).toHaveBeenCalledTimes(1);
    });

    it("repairs a ClickHouse partial-aggregate read before it runs", async () => {
      const likes = {
        name: "likes_per_user",
        schema: "bluesky",
        columns: [
          { name: "did", type: "String", nullable: false },
          { name: "likes", type: "SimpleAggregateFunction(sum, UInt64)", nullable: false },
        ],
        row_count_estimate: 8_548_150,
      } as WarehouseTableSchema;
      const fixed =
        "SELECT did, sum(likes) AS n FROM likes_per_user GROUP BY did ORDER BY n DESC LIMIT 10";
      queueSQL("SELECT did, likes FROM likes_per_user ORDER BY likes DESC LIMIT 10", fixed);
      const execute = vi.fn().mockResolvedValue("did,n\nx,1");
      const out = await generateSQLWithRepair({
        tables: [likes],
        question: "q",
        warehouseType: "clickhouse",
        execute,
      });
      expect(out.sql).toBe(fixed);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(repairPrompt(1)).toMatch(/UNMERGED partial rows/);
    });

    it("does not spend the engine-error repair budget", async () => {
      // advisory repair, then two engine-error repairs: all still allowed with maxRepairs 2
      queueSQL("SELECT * FROM nope", "SELECT a FROM t", "SELECT b FROM t", "SELECT c FROM t");
      const execute = vi
        .fn()
        .mockRejectedValueOnce(new Error("syntax error"))
        .mockRejectedValueOnce(new Error("syntax error"))
        .mockResolvedValueOnce("id\n1");
      const out = await generateSQLWithRepair({
        tables: TABLES,
        question: "q",
        warehouseType: "postgresql",
        execute,
        maxRepairs: 2,
      });
      expect(out.sql).toBe("SELECT c FROM t");
      expect(execute).toHaveBeenCalledTimes(3);
    });
  });
});
