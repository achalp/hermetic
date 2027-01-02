/**
 * Shared warehouse-query hardening — the single path BOTH Ask and Investigate
 * run their SQL through, so every reliability/error-recovery fix lands once and
 * applies to both. Today that means:
 *
 *   1. Bound the scan from engine METADATA (no table scan) before generating,
 *      so the model can't guess a too-wide window and trip "rows to read
 *      exceeded" on a billion-row table.
 *   2. Self-heal: generate → execute → on ANY engine error feed it back to the
 *      model and retry (generateSQLWithRepair). The repair prompt already knows
 *      how to fix TOO_MANY_ROWS / memory blowups / empty results.
 *
 * Future warehouse-SQL fixes belong HERE, not in a route.
 */
import type { ConversationTurn } from "@/lib/contracts/storage-types";
import type { WarehouseTableSchema } from "@/lib/contracts/warehouse-schema";
import type { WarehouseType } from "@/lib/contracts/connection-configs";
import type { WarehouseConnector } from "./connector";
import { generateSQLWithRepair } from "@/lib/sqlgen/sql-generation";
import { pickMaterializationScope } from "@/lib/sqlgen/materialization-scope";
import { PLANNER_MODEL } from "@/lib/constants";
import { withWakeLock } from "@/lib/wake-lock";
import { logger } from "@/lib/logger";

export type SqlAttemptPhase = "generating" | "executing" | "repairing";

/**
 * Best-effort metadata scan-window hint. Picks the primary table + date column
 * (a cheap Haiku call) and asks the connector to size a recent window from
 * engine metadata (no scan), then returns prompt text binding SQL-gen to it.
 * Empty string when no window can be derived — the SQL-gen system prompt's
 * generic scan-bounding guidance still applies. Shared so Ask and Investigate
 * bound their scans identically.
 */
export async function scanWindowHint(args: {
  question: string;
  tables: WarehouseTableSchema[];
  connector: Pick<WarehouseConnector, "getScanSafeWindow">;
  /** Target rows for sizing the metadata scan window (a SCAN budget, not the
   *  output cap) — see WAREHOUSE_SCAN_ROW_BUDGET. */
  scanRowBudget: number;
  model?: string;
}): Promise<string> {
  try {
    const scope = await pickMaterializationScope(
      args.question,
      args.tables,
      args.model ?? PLANNER_MODEL
    );
    if (!scope) return "";
    // A period the QUESTION names ("last month") defines what the answer must
    // cover; the metadata-sized window only bounds open-ended questions. The
    // budget window used to win unconditionally, so "last month" was answered
    // over the last ~2 weeks (playground run, 2027-01-02).
    const period = scope.period;
    const periodHint = period
      ? `\nQUESTION PERIOD: the question asks about ${period.start} to ${period.end} (inclusive, resolved from today's date). ` +
        `Filter the primary table's date column (\`${scope.dateColumn}\` on \`${scope.table}\`) to exactly >= '${period.start}' AND <= '${period.end}'. ` +
        `Do NOT substitute a different or shorter window.`
      : "";
    if (!args.connector.getScanSafeWindow) return periodHint;
    const win = await args.connector.getScanSafeWindow(
      scope.table,
      scope.dateColumn,
      args.scanRowBudget
    );
    if (!win) return periodHint;
    logger.info("Warehouse scan window", {
      table: scope.table,
      column: win.column,
      start: win.start,
      end: win.end,
      estimatedRows: win.estimatedRows,
      questionPeriod: period,
    });
    if (period) {
      // Inside the scan-safe range: nothing to add. Wider: keep the period,
      // make the query cheaper, and disclose if it still has to be cut. The
      // budget window's dates are deliberately NOT repeated: stated next to
      // the period, they invite the model to answer over them instead.
      if (period.start.slice(0, 10) >= win.start.slice(0, 10)) return periodHint;
      return (
        periodHint +
        ` COST: that period is larger than the engine's scan budget for this table (the budget covers only the most recent ~${win.estimatedRows.toLocaleString()} rows), so keep the scan cheap: aggregate server-side (GROUP BY) and select only the columns you need. ` +
        `If the engine still rejects the scan and you must cover less than the question's period, add a constant \`analysis_scope\` column stating the period actually covered — never answer a shorter period silently.`
      );
    }
    // Bind the window to the table it was sized FOR. The scope picker chooses one
    // primary table, but the query may target a DIFFERENT table (or a join), and
    // applying one table's partition window to another's column returns zero rows.
    return (
      `\nSCAN BUDGET (sized from metadata for table \`${scope.table}\`): if your main scan IS \`${scope.table}\`, constrain its \`${win.column}\` to >= '${win.start}' AND <= '${win.end}' — this window is already sized to stay under the engine's read limit, so do NOT widen it (a wider range trips "rows to read exceeded"), and keep it alongside any status/category filter. ` +
      `If your query's primary table is DIFFERENT from \`${scope.table}\` (e.g. a join pulls mainly from another table), do NOT copy this column/window — instead bound THAT table's own most-recent partition/date column to a comparable window.`
    );
  } catch {
    return "";
  }
}

/**
 * Generate + execute a warehouse query with the full shared hardening (scan
 * bound + self-healing repair). Returns the SQL that finally ran and its CSV
 * result. Throws only after exhausting repairs.
 *
 * Does NOT bail on resource-limit errors: narrowing a too-wide scan IS the
 * recovery, and neither caller has a cheaper fallback than fixing it here.
 */
export async function runWarehouseQuery(args: {
  /** Tables shown to SQL generation (the per-question selection when one ran). */
  tables: WarehouseTableSchema[];
  /** The full introspected schema the identifier check validates against. */
  schemaTables?: WarehouseTableSchema[];
  connector: WarehouseConnector;
  /** The run's stop signal (L3 fix: every connector implements SERVER-side
   *  cancellation — pg_cancel_backend, BigQuery job.cancel, ClickHouse HTTP
   *  abort — but no caller passed a signal, so Stop left warehouse queries
   *  running and BigQuery billing). Callers pass getRunSignal(). */
  signal?: AbortSignal;
  warehouseType: WarehouseType;
  /** The framed question (Ask: the user's question; Investigate: the row-pull prompt). */
  question: string;
  /** Code-gen model for SQL generation/repair. */
  model: string;
  /** Target rows for sizing the metadata scan window (a SCAN budget, not the
   *  output cap) — see WAREHOUSE_SCAN_ROW_BUDGET. */
  scanRowBudget: number;
  /** Cheaper model for the scope pick; defaults to PLANNER_MODEL. */
  scopeModel?: string;
  /** Follow-up context (prior questions + their SQL) for SQL generation. */
  priorTurns?: ConversationTurn[];
  onAttempt?: (attempt: number, phase: SqlAttemptPhase) => void;
}): Promise<{ sql: string; csv: string }> {
  const hint = await scanWindowHint({
    question: args.question,
    tables: args.tables,
    connector: args.connector,
    scanRowBudget: args.scanRowBudget,
    model: args.scopeModel,
  });
  const outcome = await generateSQLWithRepair({
    tables: args.tables,
    schemaTables: args.schemaTables,
    question: args.question + hint,
    warehouseType: args.warehouseType,
    model: args.model,
    priorTurns: args.priorTurns,
    execute: async (sql) => {
      try {
        // A warehouse query can run for minutes while the driver polls the API
        // over the network; idle sleep drops that connection (surfacing as
        // "Cannot connect to API"). Hold the wake lock for the execution, same
        // as the Docker sandbox — this path was the one gap the sandbox-only
        // wake lock left open.
        const csv = await withWakeLock("warehouse-query", () =>
          args.connector.executeSQL(sql, args.signal)
        );
        if (!csv || csv.trim() === "") throw new Error("SQL query returned no results");
        return csv;
      } catch (err) {
        // Driver-level context at the shared chokepoint — the connectors
        // themselves log nothing, so engine quirks (auth failures, dialect
        // errors) previously surfaced only as generic repair-loop errors.
        logger.warn("Warehouse SQL execution failed", {
          warehouseType: args.warehouseType,
          error: err instanceof Error ? err.message.slice(0, 300) : String(err),
        });
        throw err;
      }
    },
    onAttempt: args.onAttempt,
  });
  return { sql: outcome.sql, csv: outcome.result };
}
