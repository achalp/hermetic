/**
 * Picks the PRIMARY fact table + its main time column for a question, so the
 * materialization can bound its scan to a metadata-sized recent window
 * (connector.getScanSafeWindow) instead of the LLM guessing a window and failing
 * with "rows to read exceeded". Cheap (Haiku) and strictly best-effort: returns
 * null when no single time-partitioned table cleanly fits, in which case the
 * caller proceeds with the normal LLM-chosen window.
 */
import { generateText } from "ai";
import { withPhase } from "@/lib/cost/accumulator";
import { getModel, cachedSystem } from "@/lib/llm/client";
import { getActiveModels } from "@/lib/runtime-config";
import type { WarehouseTableSchema } from "@/lib/contracts/warehouse-schema";

export interface MaterializationScope {
  /** Bare table name (as the connector's metadata expects). */
  table: string;
  /** The time column to bound. */
  dateColumn: string;
  /**
   * The period the QUESTION itself names ("last month", "in 2025", "since
   * March"), resolved against today's date; inclusive YYYY-MM-DD. Absent when
   * the question names none. When present it — not the metadata-sized scan
   * window — defines what the query must cover.
   */
  period?: { start: string; end: string };
}

const SYSTEM_PROMPT = `You pick the PRIMARY fact table and its main time/date column for a data question, so the system can bound the scan to a recent window. Choose the single table that most directly answers the question and that has a time column to filter on. Also report the time period the QUESTION itself names, if any, as inclusive calendar dates resolved against the given today's date: "last month" = the previous full calendar month, "last year" = the previous calendar year, "in 2025" = 2025-01-01..2025-12-31, "Q3 2025" = 2025-07-01..2025-09-30, "since March" = March 1 of this year..today, "last 90 days" = today minus 90 days..today. A question with no period ("recently", "over time", "which is largest") has "period":null. Output ONLY JSON: {"table":"<name>","dateColumn":"<col>","period":{"start":"YYYY-MM-DD","end":"YYYY-MM-DD"}|null} — or {"table":null} if no single table with a time column fits (e.g. the question needs a join). No prose, no markdown.`;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A well-formed inclusive period, or undefined. */
function parsePeriod(v: unknown): { start: string; end: string } | undefined {
  if (!v || typeof v !== "object") return undefined;
  const { start, end } = v as { start?: unknown; end?: unknown };
  if (typeof start !== "string" || typeof end !== "string") return undefined;
  if (!ISO_DATE.test(start) || !ISO_DATE.test(end)) return undefined;
  if (Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end)) || start > end)
    return undefined;
  return { start, end };
}

export async function pickMaterializationScope(
  question: string,
  tables: WarehouseTableSchema[],
  model: string = getActiveModels().codeGen,
  /** Today's date (YYYY-MM-DD) for resolving relative periods; injectable for tests. */
  today: string = new Date().toISOString().slice(0, 10)
): Promise<MaterializationScope | null> {
  const catalog = tables
    .map((t) => {
      const timeCols = t.columns
        .filter((c) => /date|time|timestamp/i.test(c.type))
        .map((c) => c.name);
      return `- ${t.schema}.${t.name} — time columns: ${timeCols.join(", ") || "(none)"}`;
    })
    .join("\n");

  try {
    const result = await withPhase("assess", () =>
      generateText({
        model: getModel(model),
        system: cachedSystem(SYSTEM_PROMPT),
        prompt: `Today's date: ${today}\n\n## Tables\n${catalog}\n\n## Question\n${question}\n\nWhich single table + time column, and what period does the question name? JSON only.`,
        temperature: 0,
        maxOutputTokens: 200,
      })
    );
    const match = result.text.match(/\{[\s\S]*\}/);
    if (!match) return null;
    const parsed = JSON.parse(match[0]) as {
      table?: unknown;
      dateColumn?: unknown;
      period?: unknown;
    };
    if (typeof parsed.table !== "string" || typeof parsed.dateColumn !== "string") return null;

    // Validate against the real schema (don't trust a hallucinated table/column).
    const t = tables.find(
      (x) => `${x.schema}.${x.name}` === parsed.table || x.name === parsed.table
    );
    if (!t || !t.columns.some((c) => c.name === parsed.dateColumn)) return null;
    const period = parsePeriod(parsed.period);
    return { table: t.name, dateColumn: parsed.dateColumn, ...(period ? { period } : {}) };
  } catch {
    return null;
  }
}
