/**
 * Per-question table selection for warehouse SQL (landscape refresh 2026-12,
 * recommendation 1). Before this, every introspected table and column went
 * into the SQL-gen prompt, and the Investigate planner saw only the FIRST 12
 * tables (introspection order, not relevance) — on a real warehouse the
 * table a question needed was often not in the prompt at all.
 *
 * Shape mirrors the manifest entity pick (lib/manifest/select.ts): a compact
 * one-line-per-table INDEX goes to a cheap model, which names the tables the
 * question needs; the pick is validated against the schema and then widened
 * deterministically:
 *   - tables NAMED in the question always ride along;
 *   - tables the prior turns' SQL used ride along (a follow-up — "now by
 *     region" — keeps its tables even when its text names none);
 *   - one hop of outbound foreign keys (the dimensions a fact table joins to).
 *
 * Small schemas are untouched: below SELECT_MIN_TABLES the full schema is
 * still sent (it fits, it keeps the SQL-gen prompt cache shared across
 * questions, and there is nothing to choose). Selection must never make a
 * question unanswerable that worked before, so an unusable pick falls back to
 * keyword overlap and, failing that, to the FULL schema — today's behavior.
 *
 * NOT cached across questions (the scanWindow lesson: a cached pick serves a
 * wrong scope to a different question).
 */
import { generateText } from "ai";
import { withPhase } from "@/lib/cost/accumulator";
import { getModel, cachedSystem } from "@/lib/llm/client";
import { logger, errMessage } from "@/lib/logger";
import type { WarehouseTableSchema } from "@/lib/contracts/warehouse-schema";
import { extractTableRefs } from "./sql-refs";
import { stripNoise } from "./sql-guard";

/** At or below this many tables, the whole schema is sent (no selection). */
export const SELECT_MIN_TABLES = 20;
/** The model is asked for at most this many. */
const SELECT_DEFAULT_K = 8;
/** Model pick + named + prior-turn tables, before join widening. */
export const SELECT_HARD_CAP = 12;
/** Final cap after the foreign-key hop. */
const SELECT_WITH_JOINS_CAP = 20;
/** Largest index the model is shown; bigger schemas are pre-ranked lexically. */
export const SELECT_INDEX_MAX = 150;
/** Column names listed per table in the index. */
const INDEX_COLUMNS = 30;

export interface TableSelection {
  tables: WarehouseTableSchema[];
  /** False when the full schema was kept (small schema, or nothing usable). */
  selected: boolean;
  /** How the set was chosen, for logs and tests. */
  via: "full_schema" | "model" | "keyword_fallback" | "full_schema_fallback";
}

const qualified = (t: WarehouseTableSchema) => `${t.schema}.${t.name}`;

const STOP = new Set(
  "the and for with from that this what which when where how many much per each over by of in on to is are was were show me top most least between across all".split(
    " "
  )
);

function tokens(text: string): string[] {
  return text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !STOP.has(t))
    .map((t) => (t.length > 4 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t));
}

/** Question-token overlap: table name ×3, column names ×2, description ×1. */
function lexicalScore(t: WarehouseTableSchema, questionTokens: Set<string>): number {
  const name = new Set(tokens(t.name));
  const cols = new Set(t.columns.flatMap((c) => tokens(c.name)));
  const desc = new Set(
    tokens(`${t.description ?? ""} ${t.columns.map((c) => c.description ?? "").join(" ")}`)
  );
  let score = 0;
  for (const q of questionTokens) {
    score += name.has(q) ? 3 : cols.has(q) ? 2 : desc.has(q) ? 1 : 0;
  }
  return score;
}

function rank(tables: WarehouseTableSchema[], question: string) {
  const q = new Set(tokens(question));
  return tables
    .map((t, i) => ({ t, i, score: lexicalScore(t, q) }))
    .sort(
      (a, b) => b.score - a.score || b.t.row_count_estimate - a.t.row_count_estimate || a.i - b.i
    );
}

/** One line per table: everything a pick needs, nothing it doesn't. */
export function buildTableIndex(tables: WarehouseTableSchema[]): string {
  return tables
    .map((t) => {
      const rows =
        t.row_count_estimate > 0
          ? `~${t.row_count_estimate.toLocaleString()} rows`
          : "size unknown";
      const desc = t.description
        ? `: ${t.description.replace(/\s+/g, " ").trim().slice(0, 160)}`
        : "";
      const cols = t.columns.slice(0, INDEX_COLUMNS).map((c) => c.name);
      const more =
        t.columns.length > INDEX_COLUMNS ? `, … (+${t.columns.length - INDEX_COLUMNS} more)` : "";
      return `- ${qualified(t)} (${rows})${desc} — columns: ${cols.join(", ")}${more}`;
    })
    .join("\n");
}

const SYSTEM_PROMPT =
  `You choose which warehouse tables a SQL query needs to answer a data question. ` +
  `You see one line per table (name, size, description, columns). Pick the FEWEST tables that suffice — ` +
  `include every table the query must JOIN (facts AND the dimensions holding the labels the question groups or filters by). ` +
  `Reply with ONLY a JSON object: {"tables": ["schema.table", ...]}. No prose, no markdown.`;

function buildTableSelectionPrompt(index: string, question: string): string {
  return `## Tables\n${index}\n\n## Question\n${question}\n\nWhich tables (at most ${SELECT_DEFAULT_K})? JSON only.`;
}

/** Resolve the model's names against the schema; hallucinations are dropped. */
export function parseTableSelection(
  raw: string,
  tables: WarehouseTableSchema[]
): WarehouseTableSchema[] {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return [];
  let names: unknown;
  try {
    names = (JSON.parse(match[0]) as { tables?: unknown }).tables;
  } catch {
    return [];
  }
  if (!Array.isArray(names)) return [];
  const out: WarehouseTableSchema[] = [];
  for (const n of names) {
    if (typeof n !== "string") continue;
    const want = n.replace(/[`"]/g, "").trim().toLowerCase();
    const hit =
      tables.find((t) => qualified(t).toLowerCase() === want) ??
      // A bare name only resolves when it is unambiguous.
      (() => {
        const bare = tables.filter((t) => t.name.toLowerCase() === want.split(".").pop());
        return bare.length === 1 ? bare[0] : undefined;
      })();
    if (hit && !out.includes(hit)) out.push(hit);
  }
  return out;
}

/** Tables whose name appears as a word in the question. */
function namedIn(question: string, tables: WarehouseTableSchema[]): WarehouseTableSchema[] {
  const q = question.toLowerCase();
  return tables.filter((t) => {
    const n = t.name.toLowerCase();
    if (n.length < 3) return false;
    const re = new RegExp(`(^|[^a-z0-9_])${n.replace(/[^a-z0-9_]/g, "\\$&")}($|[^a-z0-9_])`);
    return re.test(q) || (n.includes("_") && q.includes(n.replace(/_/g, " ")));
  });
}

/** Tables the prior turns' SQL referenced. */
function usedBy(priorSql: string[], tables: WarehouseTableSchema[]): WarehouseTableSchema[] {
  const keys = new Set(priorSql.flatMap((s) => extractTableRefs(stripNoise(s)).map((r) => r.key)));
  return tables.filter((t) => keys.has(t.name.toLowerCase()));
}

/**
 * Deterministic widening + capping of a pick. Pure, so the rules are testable
 * without a model. Returned in SCHEMA order: the same set always renders the
 * same prompt bytes (cache-friendly).
 */
export function finalizeSelection(
  picked: WarehouseTableSchema[],
  all: WarehouseTableSchema[],
  question: string,
  priorSql: string[] = []
): WarehouseTableSchema[] {
  const set: WarehouseTableSchema[] = [];
  const add = (t: WarehouseTableSchema, cap: number) => {
    if (!set.includes(t) && set.length < cap) set.push(t);
  };
  // Named and prior-turn tables first: they must survive the cap.
  for (const t of [...namedIn(question, all), ...usedBy(priorSql, all), ...picked])
    add(t, SELECT_HARD_CAP);

  // One hop of outbound FKs, resolved by name within the same schema first.
  for (const t of [...set]) {
    for (const fk of t.foreign_keys ?? []) {
      const ref = fk.references_table.toLowerCase().split(".").pop();
      const target =
        all.find((x) => x.schema === t.schema && x.name.toLowerCase() === ref) ??
        all.find((x) => x.name.toLowerCase() === ref);
      if (target) add(target, SELECT_WITH_JOINS_CAP);
    }
  }
  return all.filter((t) => set.includes(t));
}

/**
 * Choose the tables to show SQL generation (and the Investigate planner) for
 * one question. Best-effort: any failure keeps the full schema.
 */
export async function selectTablesForQuestion(args: {
  tables: WarehouseTableSchema[];
  question: string;
  /** SQL of prior conversation turns (follow-up continuity). */
  priorSql?: string[];
  model: string;
}): Promise<TableSelection> {
  const { tables, question } = args;
  if (tables.length <= SELECT_MIN_TABLES) {
    return { tables, selected: false, via: "full_schema" };
  }
  const ranked = rank(tables, question);
  const candidates =
    tables.length > SELECT_INDEX_MAX ? ranked.slice(0, SELECT_INDEX_MAX).map((r) => r.t) : tables;

  let picked: WarehouseTableSchema[] = [];
  try {
    const result = await withPhase("assess", () =>
      generateText({
        model: getModel(args.model),
        system: cachedSystem(SYSTEM_PROMPT),
        prompt: buildTableSelectionPrompt(buildTableIndex(candidates), question),
        temperature: 0,
        maxOutputTokens: 400,
      })
    );
    picked = parseTableSelection(result.text, candidates);
  } catch (err) {
    logger.warn("Warehouse table selection failed; using keyword fallback", {
      error: errMessage(err),
    });
  }

  let via: TableSelection["via"] = "model";
  if (picked.length === 0) {
    picked = ranked
      .filter((r) => r.score > 0)
      .slice(0, SELECT_DEFAULT_K)
      .map((r) => r.t);
    via = "keyword_fallback";
  }
  const final = finalizeSelection(picked, tables, question, args.priorSql);
  if (final.length === 0) {
    return { tables, selected: false, via: "full_schema_fallback" };
  }
  logger.info("Warehouse table selection", {
    via,
    of: tables.length,
    tables: final.map(qualified),
  });
  return { tables: final, selected: true, via };
}
