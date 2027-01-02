/**
 * Static checks on generated warehouse SQL, run BEFORE the query reaches the
 * warehouse (landscape refresh 2026-12, recommendation 2):
 *
 *   - checkIdentifiers: a FROM/JOIN table that is not in the introspected
 *     schema, or a qualified `alias.column` whose table has no such column.
 *     Today those reach the engine, fail (a billed failed job on BigQuery),
 *     and only then repair. Catching them here repairs for the price of one
 *     LLM call and no warehouse round-trip.
 *   - checkJoinFanOut: SUM/AVG over a column of the "one" side of a
 *     one-to-many join, in the same SELECT. Each one-side row is repeated
 *     once per matching many-side row, so the total is silently inflated.
 *     The engine runs it happily — no error ever reaches the repair loop.
 *
 * Precision over recall, by construction. Every rule only fires on what it
 * can resolve: an alias bound to two different tables, a derived table, a
 * CTE, a double-quoted identifier (blanked by stripNoise), a comma join, or a
 * table function is simply not checked. A missed error still reaches the
 * engine and the existing post-error repair, exactly as before; a FALSE
 * positive would cost a repair call, which is why the caller treats both
 * checks as advisory (one repair each, then the engine decides).
 */
import type { WarehouseTableSchema } from "@/lib/contracts/warehouse-schema";
import { stripNoise } from "./sql-guard";

/** Words that can follow a table reference but are never its alias. */
const NOT_AN_ALIAS = new Set(
  (
    "where on join left right inner outer full cross natural using group order limit " +
    "having window qualify union except intersect minus settings final sample prewhere " +
    "tablesample for at before array global any all semi anti asof pivot unpivot " +
    "match_recognize changes with as select from offset fetch lateral into values " +
    "partition straight_join use force ignore"
  ).split(" ")
);

/** A FROM/JOIN target that is a keyword introducing something else. */
const NOT_A_TABLE = new Set(["only", "lateral", "unnest", "table", "select", "values", "dual"]);

/** Catalog schemas whose tables are never introspected but are legitimate. */
const SYSTEM_SCHEMAS = new Set(["information_schema", "pg_catalog", "system", "sys"]);

export interface TableRef {
  /** The reference as written (backticks kept). */
  raw: string;
  /** Lower-cased last path segment — the table name. */
  key: string;
  /** Lower-cased path segments. */
  segments: string[];
  alias?: string;
  /** Offset of the FROM/JOIN keyword in the noise-stripped SQL. */
  at: number;
  /** Span of the reference + alias, so column scanning can skip it. */
  span: [number, number];
  /** Start offset of the innermost enclosing SELECT scope (-1 = top level). */
  scope: number;
  /** Introduced by JOIN (vs FROM). */
  isJoin: boolean;
}

function segmentsOf(raw: string): string[] {
  return raw
    .replace(/`/g, "")
    .split(".")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * For each offset, the start of the innermost paren group that holds a SELECT
 * scope (its first token is SELECT or WITH), or -1 for the top level. A FROM
 * inside EXTRACT(year FROM d) sits in a non-SELECT group, so callers can skip it.
 */
function scopeIndex(sql: string): { scopeAt: Int32Array; groupIsSelect: Int32Array } {
  const scopeAt = new Int32Array(sql.length);
  // -1 = top level, -2 = inside a non-SELECT paren group
  const groupIsSelect = new Int32Array(sql.length);
  const stack: { start: number; select: boolean }[] = [];
  let currentScope = -1;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (c === "(") {
      const select = /^\s*(select|with)\b/i.test(sql.slice(i + 1, i + 16));
      stack.push({ start: i, select });
      if (select) currentScope = i;
    } else if (c === ")") {
      stack.pop();
      currentScope = -1;
      for (let j = stack.length - 1; j >= 0; j--) {
        if (stack[j].select) {
          currentScope = stack[j].start;
          break;
        }
      }
    }
    scopeAt[i] = currentScope;
    const top = stack[stack.length - 1];
    groupIsSelect[i] = !top ? -1 : top.select ? 1 : -2;
  }
  return { scopeAt, groupIsSelect };
}

const IDENT_SEG = String.raw`(?:\`[^\`]+\`|[A-Za-z_][\w$-]*)`;
const REF_RE = new RegExp(
  String.raw`\b(FROM|JOIN)\s+(${IDENT_SEG}(?:\s*\.\s*(?:${IDENT_SEG}|\*))*)(\s*\()?(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?`,
  "gi"
);

/** CTE names: `WITH [RECURSIVE] name AS (` and `, name AS (`. */
function cteNames(sql: string): Set<string> {
  const out = new Set<string>();
  const re = /(?:\bWITH\s+(?:RECURSIVE\s+)?|,\s*)([A-Za-z_]\w*)\s+AS\s*\(/gi;
  for (let m; (m = re.exec(sql));) out.add(m[1].toLowerCase());
  return out;
}

/**
 * Every resolvable FROM/JOIN base-table reference. `sql` must already be
 * noise-stripped. Table functions, subqueries, CTE names and FROMs inside
 * non-SELECT parens (EXTRACT, SUBSTRING, TRIM, IS DISTINCT FROM) are excluded.
 */
export function extractTableRefs(sql: string): TableRef[] {
  const { scopeAt, groupIsSelect } = scopeIndex(sql);
  const ctes = cteNames(sql);
  const refs: TableRef[] = [];
  for (let m; (m = REF_RE.exec(sql));) {
    const at = m.index;
    if (groupIsSelect[at] === -2) continue; // EXTRACT(x FROM d) and friends
    const before = sql.slice(Math.max(0, at - 12), at);
    if (/\bdistinct\s*$/i.test(before)) continue; // IS DISTINCT FROM
    if (/\barray\s*$/i.test(before)) continue; // ClickHouse ARRAY JOIN <array column>
    if (m[3]) continue; // table function: UNNEST(…), numbers(…), TABLE(FLATTEN(…))
    const raw = m[2];
    const segments = segmentsOf(raw);
    const key = segments[segments.length - 1] ?? "";
    if (!key || NOT_A_TABLE.has(key) || ctes.has(key)) continue;
    const aliasRaw = m[4];
    const alias = aliasRaw && !NOT_AN_ALIAS.has(aliasRaw.toLowerCase()) ? aliasRaw : undefined;
    const end = alias ? m.index + m[0].length : m.index + m[0].length - (aliasRaw?.length ?? 0);
    refs.push({
      raw,
      key,
      segments,
      alias: alias?.toLowerCase(),
      at,
      span: [at, end],
      scope: scopeAt[at],
      isJoin: m[1].toLowerCase() === "join",
    });
    // An alias candidate that was really a keyword must stay scannable.
    if (aliasRaw && !alias) REF_RE.lastIndex = end;
  }
  return refs;
}

/** Lower-cased table name → schema, when unambiguous. */
function tableIndex(tables: WarehouseTableSchema[]): Map<string, WarehouseTableSchema | null> {
  const byName = new Map<string, WarehouseTableSchema | null>();
  for (const t of tables) {
    const k = t.name.toLowerCase();
    byName.set(k, byName.has(k) ? null : t); // null = same name in two schemas
  }
  return byName;
}

function isCheckable(ref: TableRef): boolean {
  if (ref.segments.some((s) => SYSTEM_SCHEMAS.has(s))) return false;
  if (ref.raw.includes("*") || ref.raw.includes("$")) return false; // BQ wildcard, Snowflake stage
  return true;
}

/** Alias (and bare table name) → table, dropping any name bound to two different tables. */
function aliasMap(
  refs: TableRef[],
  byName: Map<string, WarehouseTableSchema | null>,
  scope?: number
): Map<string, WarehouseTableSchema> {
  const bound = new Map<string, WarehouseTableSchema | null>();
  const bind = (name: string, t: WarehouseTableSchema) => {
    const prev = bound.get(name);
    bound.set(name, prev === undefined || prev === t ? t : null);
  };
  for (const r of refs) {
    if (scope !== undefined && r.scope !== scope) continue;
    const t = byName.get(r.key);
    if (!t || !isCheckable(r)) continue;
    bind(r.key, t);
    if (r.alias) bind(r.alias, t);
  }
  const out = new Map<string, WarehouseTableSchema>();
  for (const [k, v] of bound) if (v) out.set(k, v);
  return out;
}

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

/** Up to 3 close names: small edit distance, or one contains the other. */
function suggest(name: string, candidates: string[]): string[] {
  const n = name.toLowerCase();
  return candidates
    .map((c) => ({ c, d: editDistance(n, c.toLowerCase()) }))
    .filter(
      ({ c, d }) =>
        d <= Math.max(2, Math.floor(n.length / 4)) ||
        (n.length >= 4 && (c.toLowerCase().includes(n) || n.includes(c.toLowerCase())))
    )
    .sort((a, b) => a.d - b.d)
    .slice(0, 3)
    .map(({ c }) => c);
}

function hasColumn(t: WarehouseTableSchema, col: string): boolean {
  const c = col.toLowerCase();
  return t.columns.some((x) => {
    const n = x.name.toLowerCase();
    // Nested fields may be introspected flattened (BigQuery RECORD paths).
    return n === c || n.startsWith(c + ".") || n.startsWith(c + "[");
  });
}

/**
 * Returns a repair message naming every unknown table and every unknown
 * qualified column, with close matches from the real schema; null when the
 * query references nothing it can prove is missing.
 */
export function checkIdentifiers(rawSql: string, tables: WarehouseTableSchema[]): string | null {
  if (tables.length === 0) return null;
  const sql = stripNoise(rawSql);
  const byName = tableIndex(tables);
  const refs = extractTableRefs(sql);
  const problems: string[] = [];

  const allNames = tables.map((t) => t.name);
  // Names that qualify a correlated array reference: BigQuery
  // `FROM orders o JOIN o.items AS item` reads `o.items` as a path, not a table.
  const boundNames = new Set(refs.flatMap((r) => (r.alias ? [r.alias, r.key] : [r.key])));
  const reportedTables = new Set<string>();
  for (const r of refs) {
    if (!isCheckable(r) || byName.has(r.key) || reportedTables.has(r.key)) continue;
    if (r.segments.length >= 2 && boundNames.has(r.segments[0])) continue;
    reportedTables.add(r.key);
    const close = suggest(r.key, allNames);
    problems.push(
      `table ${r.raw} does not exist in the schema` +
        (close.length ? ` — did you mean ${close.join(" / ")}?` : "")
    );
  }

  // Qualified column references. Blank the FROM/JOIN reference spans first so
  // `FROM sales.orders` is not read as column `orders` of an alias `sales`.
  let body = sql;
  for (const r of refs) {
    body = body.slice(0, r.span[0]) + " ".repeat(r.span[1] - r.span[0]) + body.slice(r.span[1]);
  }
  const aliases = aliasMap(refs, byName);
  const colRe = /(^|[^\w.`$])([A-Za-z_]\w*)\s*\.\s*(`[^`]+`|[A-Za-z_][\w]*)(?!\w)(?!\s*\()/g;
  const reportedCols = new Set<string>();
  for (let m; (m = colRe.exec(body));) {
    const alias = m[2].toLowerCase();
    const t = aliases.get(alias);
    if (!t || t.columns.length === 0) continue;
    const col = m[3].replace(/`/g, "");
    if (col.startsWith("_") || col.includes("$")) continue; // pseudo-columns
    if (hasColumn(t, col)) continue;
    const id = `${alias}.${col.toLowerCase()}`;
    if (reportedCols.has(id)) continue;
    reportedCols.add(id);
    const close = suggest(
      col,
      t.columns.map((c) => c.name)
    );
    problems.push(
      `column ${m[2]}.${col} does not exist on table ${t.name}` +
        (close.length ? ` — did you mean ${close.join(" / ")}?` : "")
    );
  }

  if (problems.length === 0) return null;
  return (
    "This query names identifiers that are NOT in the database schema, so it would fail on the warehouse: " +
    problems.slice(0, 8).join("; ") +
    ". Use ONLY the tables and columns listed in the schema — rewrite the query with the real names."
  );
}

// ── Join fan-out ────────────────────────────────────────────────────────────

/** Columns known to be unique: single-column primary keys and FK targets. */
function uniqueColumns(tables: WarehouseTableSchema[]): Set<string> {
  const out = new Set<string>();
  for (const t of tables) {
    if (t.primary_key?.length === 1) out.add(`${t.name}.${t.primary_key[0]}`.toLowerCase());
    for (const fk of t.foreign_keys ?? []) {
      out.add(`${fk.references_table}.${fk.references_column}`.toLowerCase());
    }
  }
  return out;
}

/** FK columns that are not their table's (single-column) key: the "many" side. */
function manyColumns(tables: WarehouseTableSchema[]): Set<string> {
  const out = new Set<string>();
  for (const t of tables) {
    const pk = t.primary_key?.length === 1 ? t.primary_key[0].toLowerCase() : undefined;
    for (const fk of t.foreign_keys ?? []) {
      if (fk.column.toLowerCase() !== pk) out.add(`${t.name}.${fk.column}`.toLowerCase());
    }
  }
  return out;
}

const ON_CLAUSE_END =
  /\b(?:JOIN|WHERE|GROUP\s+BY|ORDER\s+BY|HAVING|LIMIT|WINDOW|QUALIFY|UNION|EXCEPT|INTERSECT|LEFT|RIGHT|INNER|FULL|CROSS)\b|\)|$/i;

/**
 * Flags SUM/AVG over a column of the ONE side of a one-to-many join within the
 * same SELECT. Uses only key metadata: a join `a.x = b.y` is one-to-many when
 * `a.x` is a known-unique key and `b.y` is a foreign-key column. Without that
 * metadata nothing fires.
 */
export function checkJoinFanOut(rawSql: string, tables: WarehouseTableSchema[]): string | null {
  const sql = stripNoise(rawSql);
  const byName = tableIndex(tables);
  const refs = extractTableRefs(sql);
  if (!refs.some((r) => r.isJoin)) return null;
  const unique = uniqueColumns(tables);
  const many = manyColumns(tables);
  const { scopeAt } = scopeIndex(sql);

  const scopes = new Set(refs.filter((r) => r.isJoin).map((r) => r.scope));
  for (const scope of scopes) {
    const aliases = aliasMap(refs, byName, scope);
    // Tables in this scope whose rows a join multiplies.
    const multiplied = new Map<string, string>(); // table name → the many-side table
    for (const r of refs.filter((x) => x.isJoin && x.scope === scope)) {
      const rest = sql.slice(r.span[1]);
      const on = /^\s*ON\b/i.exec(rest);
      if (!on) continue;
      const after = rest.slice(on[0].length);
      const end = ON_CLAUSE_END.exec(after);
      const clause = after.slice(0, end ? end.index : after.length);
      const eqRe =
        /([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)/g;
      for (let m; (m = eqRe.exec(clause));) {
        const ta = aliases.get(m[1].toLowerCase());
        const tb = aliases.get(m[3].toLowerCase());
        if (!ta || !tb || ta === tb) continue;
        const ka = `${ta.name}.${m[2]}`.toLowerCase();
        const kb = `${tb.name}.${m[4]}`.toLowerCase();
        if (unique.has(ka) && many.has(kb)) multiplied.set(ta.name, tb.name);
        else if (unique.has(kb) && many.has(ka)) multiplied.set(tb.name, ta.name);
      }
    }
    if (multiplied.size === 0) continue;

    const aggRe = /\b(SUM|AVG)\s*\(\s*(?!DISTINCT\b)([^()]*?)\)/gi;
    for (let m; (m = aggRe.exec(sql));) {
      if (scopeAt[m.index] !== scope) continue;
      const colRe = /([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)/g;
      for (let c; (c = colRe.exec(m[2]));) {
        const t = aliases.get(c[1].toLowerCase());
        const manySide = t && multiplied.get(t.name);
        if (!t || !manySide) continue;
        return (
          `This query computes ${m[1].toUpperCase()}(${c[1]}.${c[2]}) over a one-to-many join: each ${t.name} row is ` +
          `repeated once per matching ${manySide} row, so the ${m[1].toUpperCase()} is INFLATED (it counts ${t.name} ` +
          `values multiple times). Aggregate ${manySide} to the ${t.name} grain in a subquery/CTE FIRST (one row per ` +
          `${t.name} key), then join that to ${t.name}; or compute the ${t.name} measure in its own subquery before ` +
          `the join. Do NOT use SUM(DISTINCT …) — it silently drops legitimately equal values.`
        );
      }
    }
  }
  return null;
}

// ── ClickHouse aggregate-state columns ──────────────────────────────────────

/** `SimpleAggregateFunction(sum, UInt64)` → {kind: "simple", fn: "sum"}. */
function aggStateType(type: string): { kind: "simple" | "state"; fn: string } | null {
  const m =
    /^\s*(?:Nullable\()?\s*(SimpleAggregateFunction|AggregateFunction)\(\s*([A-Za-z_]\w*)/.exec(
      type
    );
  if (!m) return null;
  return { kind: m[1] === "SimpleAggregateFunction" ? "simple" : "state", fn: m[2] };
}

/**
 * Names of the calls enclosing offset `at`, innermost first, up to the
 * enclosing SELECT scope: `sum(toFloat64(x))` → ["tofloat64", "sum"].
 */
function enclosingCalls(sql: string, at: number): string[] {
  const out: string[] = [];
  let depth = 0;
  for (let i = at - 1; i >= 0; i--) {
    const c = sql[i];
    if (c === ")") depth++;
    else if (c === "(") {
      if (depth > 0) {
        depth--;
        continue;
      }
      if (/^\s*(select|with)\b/i.test(sql.slice(i + 1, i + 16))) break; // scope boundary
      const m = /([A-Za-z_]\w*)\s*$/.exec(sql.slice(Math.max(0, i - 64), i));
      if (m) out.push(m[1].toLowerCase());
    }
  }
  return out;
}

/**
 * ClickHouse Aggregating/SummingMergeTree tables store PARTIAL aggregates: a
 * key has several rows until background merges run, and may never be fully
 * merged. Reading such a column as if it were a plain value silently
 * under-counts (observed on the public playground: bluesky.likes_per_user had
 * 8.55M rows for 7.27M users; the top user's likes came out 2% low).
 *   - SimpleAggregateFunction(f, T) columns must be read through f(col) with
 *     GROUP BY (or from the table with FINAL);
 *   - AggregateFunction(f, …) states through fMerge(col) with GROUP BY —
 *     finalizeAggregation(col) finalizes each partial row on its own.
 * Precision rules: only columns whose type says so; only occurrences in the
 * SELECT scope that references the table; a name that is also a SELECT alias
 * anywhere in the query is skipped; a table read with FINAL is skipped.
 */
export function checkAggregateStateColumns(
  rawSql: string,
  tables: WarehouseTableSchema[]
): string | null {
  const sql = stripNoise(rawSql);
  const byName = tableIndex(tables);
  const refs = extractTableRefs(sql);
  const { scopeAt } = scopeIndex(sql);

  for (const r of refs) {
    const t = byName.get(r.key);
    if (!t || !isCheckable(r)) continue;
    if (/^\s*FINAL\b/i.test(sql.slice(r.span[1]))) continue;
    // Other tables in the same scope, for ambiguity of unqualified names.
    const peers = refs
      .filter((x) => x !== r && x.scope === r.scope)
      .map((x) => byName.get(x.key))
      .filter((x): x is WarehouseTableSchema => !!x && x !== t);

    for (const c of t.columns) {
      const st = aggStateType(c.type);
      if (!st) continue;
      const name = c.name;
      const esc = name.replace(/[^\w]/g, "\\$&");
      // A SELECT alias of the same name (with or without AS) makes bare
      // occurrences ambiguous — e.g. `sum(likes) AS likes … ORDER BY likes`.
      if (new RegExp(`(?:\\bAS\\s+|\\)\\s+)\`?${esc}\`?(?![\\w(])`, "i").test(sql)) continue;
      const qualifiers = new Set([r.key, ...(r.alias ? [r.alias] : [])]);
      const unqualifiedOk = !peers.some((p) => p.columns.some((pc) => pc.name === name));
      const occ = new RegExp(
        `(^|[^\\w$.])(?:([A-Za-z_]\\w*)\\s*\\.\\s*)?\`?${esc}\`?(?![\\w(])`,
        "g"
      );
      for (let m; (m = occ.exec(sql));) {
        const at = m.index + m[1].length;
        if (scopeAt[at] !== r.scope) continue;
        if (at >= r.span[0] && at < r.span[1]) continue;
        const q = m[2]?.toLowerCase();
        if (q ? !qualifiers.has(q) : !unqualifiedOk) continue;
        const calls = enclosingCalls(sql, at);
        const f = st.fn.toLowerCase();
        const ok = calls.some((fn) =>
          st.kind === "simple" ? fn.startsWith(f) : fn.startsWith(f) && /merge(state)?$/.test(fn)
        );
        if (ok) continue;
        const fn = calls[0] ?? "";
        const shown = `${m[2] ? `${m[2]}.` : ""}${name}`;
        return st.kind === "simple"
          ? `Column ${shown} of ${t.name} is ${c.type}: ${t.name} stores UNMERGED partial rows (a key can have several ` +
              `rows until background merges run), so reading ${name} directly under-counts. Re-aggregate it: ` +
              `${st.fn}(${name}) with GROUP BY the table's key (do this in a subquery BEFORE any join, and filter ` +
              `with HAVING, not WHERE, on the merged value), or read FROM ${t.name} FINAL.`
          : `Column ${shown} of ${t.name} is ${c.type}, a partial aggregate STATE: merge it with ` +
              `${st.fn}Merge(${name}) and GROUP BY the table's key (in a subquery before any join). ` +
              (fn === "finalizeaggregation"
                ? `finalizeAggregation() finalizes each partial row separately and gives wrong totals here. `
                : "") +
              `Do not read the state column directly.`;
      }
    }
  }
  return null;
}
