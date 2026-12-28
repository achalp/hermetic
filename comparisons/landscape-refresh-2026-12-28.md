# Landscape refresh: December 2026

_Last updated: 2026-12-28. This follows
[landscape-refresh-2026-08-02.md](./landscape-refresh-2026-08-02.md) and the
2026-08-05 Hex, Vanna and Wren AI comparisons. The Hermetic feature set comes
from README.md, docs/mcp.md, docs/warehouses.md and the
[September post](../release-notes/hermetic-blog-post-september.md), checked
against the code at `c3e0391` (2026-10-06). Competitor claims carry a source
URL. **[vendor]** means the only source is the vendor's own material.
**[3rd-party]** means the only source is an aggregator or review site and could
not be confirmed. **[unverified]** means I could not confirm the claim at all._

---

## 1. Positioning summary

Since August the market has split around one idea: a **governed context layer**
that sits under an agent. Hex has the Knowledge Engine and imports dbt
semantics. Databricks has Genie Ontology. Snowflake has Business Ontology.
ThoughtSpot has Spotter Semantics and AgentSpot. ChatGPT's Data agent reads all
of these. Wren and Hex both adopted the Apache Ossie interchange format. The
general assistants now ship dashboards of their own: Claude Data has certified
queries and live sharing, and ChatGPT Work has a Data agent. Every one of these
is hosted, multi-user and warehouse-first, and all but ThoughtSpot's new
customer-hosted option run in the vendor's cloud.

Hermetic's quadrant is unchanged and still nearly empty: open source,
single-user and local. In it the model writes arbitrary Python and SQL without
seeing rows, the code runs in a sandbox that blocks the network by construction,
and every narrative number can be traced to a computation. The nearest new
entrant is DuckDB's **dux** (December, preview). It is local and open source,
but it is a SQL client with an AI, not an analyst with verification.

Hermetic's weak flank is **warehouse NL→SQL at scale**. It has no table
retrieval, no semantic layer or metrics, no pre-execution identifier
validation, and no benchmark. That is the exact axis competitors are spending
on. The moat is still above SQL: blind Python execution, Investigate,
enforcement and verification. But the floor below it has risen.

## 2. What changed since August, by competitor

### Hex: rewrite to "Hex 4.0", Knowledge Engine, dbt semantics

- **Aug 4:** Evals to measure Hex Agent performance and test context changes.
  **Dec 8:** Evals can be built from Context Studio or agent threads, with
  rubrics that grade the reasoning as well as the answer, and can run on a
  schedule. [vendor] https://hex.tech/blog/category/product/ ·
  https://learn.hex.tech/changelog
- **Aug 27:** Generative Chart Controls. [vendor] (same blog)
- **Nov 10:** Hex 4.0 public beta. Projects are fully code-defined, so they can
  be diffed and versioned. External agents (Claude, Codex, Cursor) can build and
  push projects. A new execution engine replaces the Python kernels. Existing
  projects are not migrated. [vendor] https://learn.hex.tech/changelog
- **Nov 19:** Knowledge Engine. A graph-based context system where a nightly
  curator agent ranks knowledge from Verified to Debunked. [vendor] (same
  changelog)
- **Dec 1 / Dec 15:** An MCP server ("every agent's favorite data platform"),
  4.0 support for MCP, CLI and Slack, and auto model routing. Hex claims a
  median cost reduction of more than 80% per agent run; that is internal and
  [vendor]. It also added Trino-based engines (Athena, Starburst). (same
  sources)
- **Dec 17:** Imports dbt v2 semantic models through Apache Ossie, kept in sync
  through the CLI or a GitHub Action. [vendor] (same changelog)

What this means: Hex now has a curated, self-learning context layer, an eval
harness, and agent-authored, versionable projects. Those are the three things
Hermetic lacks on the warehouse side.

### Julius: wider output types, a ChatGPT plugin, notebooks dropped (all third-party)

- A ChatGPT plugin ("@Julius") for analyzing files, building presentations and
  publishing sites, reportedly from Oct 15. The plugin listing exists:
  https://chatgpt.com/plugins/plugin_asdk_app_6ac840146dd88191a1fc2d8867adbba1 ·
  the date is [3rd-party] https://theaiagentindex.com/agents/julius
- Notebooks discontinued (Aug), custom subdomains for published sites, and a
  "Patch" partial-edit tool. [3rd-party] https://myclaw.ai/ru/blog/julius-ai-review
- Julius 1.2 / 1.2 Max models with agentic research (May) and a Browserbase
  browser agent (Jul). [3rd-party] https://theresanaiforthat.com/model/julius-1-2-max/
- julius.ai/changelog returned 403, so none of the items above is confirmed
  from the primary source.

What this means: Julius is moving toward a general content generator (sites,
decks, video). It is drifting away from analysis rigor, and away from
Hermetic.

### Power BI Copilot / Fabric: consolidation into Fabric IQ and M365 Copilot

- Fabric data agents are exposed as **MCP endpoints** and can be consumed from
  Microsoft Foundry through Fabric IQ (preview). Answers can leave the Fabric
  compliance boundary when Foundry calls them. Requires F2+ or P1+ capacity.
  Doc updated 2026-12-21. https://learn.microsoft.com/en-us/fabric/data-science/data-agent-foundry-fabric-iq
- The integration between Copilot in Power BI and Fabric data agents is being
  retired from 2026-08-26. [unverified date; the source is a Microsoft
  employee's community post via search]
  https://learn.microsoft.com/en-us/fabric/data-science/data-agent-copilot-powerbi
- Standalone Power BI Copilot (web, Teams, mobile) is reportedly retiring by
  the end of January 2027 in favor of M365 Copilot and Fabric IQ, with a
  Copilot tenant-default change on 2026-12-08. [3rd-party]
  https://www.hubsite365.com/en-ww/crm-pages/5-things-you-need-to-know-about-in-november-2026-power-bi-update-01920b78-d619-4f2e-aa1c-e26bcc8f0630.htm ·
  https://www.intelegain.com/power-bi-november-2026-updates-whats-new-and-what-it-means-for-businesses/
- The September summary lists "M365 Copilot coming to Power BI" (preview) and
  "Power BI data answers in Copilot Chat" (GA). [unverified; the page returned
  403] https://community.fabric.microsoft.com/t5/Power-BI-Updates-Blog/Power-BI-September-2026-Feature-Summary/ba-p/5325831

What this means: Microsoft is folding BI Q&A into its general assistant,
grounded in semantic models. It is still capacity-licensed and tenant-bound.

### ThoughtSpot: AgentSpot, customer-hosted deployment, Claude

- **Oct 22:** AgentSpot, "multiplayer AI". Shareable goal-based agents and
  workflows on the ThoughtSpot semantic layer, inheriting row-level security. A
  free tier with no user limit and 25 credits a week (per TechTarget). [vendor
  - trade]
    https://www.thoughtspot.com/press-releases/introducing-agentspot-from-chatbots-to-multiplayer-ai ·
    https://www.techtarget.com/data-technologies/news/366652510/AgentSpot-a-means-for-ThoughtSpot-users-to-build-and-share-AI
- **Nov 18:** Customer-hosted deployment, with the control plane in the
  customer's GCP or AWS account. Spotter currently runs only on GCP. [vendor]
  https://www.thoughtspot.com/press-releases/thoughtspot-introduces-customer-hosted-deployment-giving-enterprises-full-control-of-their-data-and-ai ·
  https://www.thoughtspot.com/blog/customer-hosted-agentic-analytics-in-your-own-cloud
- **Nov 18:** Deeper Claude integration: a Spotter MCP connector into Claude and
  "Send to ThoughtSpot" back. [vendor]
  https://www.thoughtspot.com/press-releases/thoughtspot-deepens-integration-with-claude-to-advance-agentic-analytics-for-the-enterprise
- **Sep 10:** Spotter and SpotterCode listed in ChatGPT Work. [3rd-party feed]
  https://in.indeed.com/cmp/Thoughtspot-3/about/updates

What this means: "your own cloud" now exists at the enterprise tier. It is
self-hosted SaaS for a company, not local-first for a person, but it weakens
"hosted-only" as a contrast.

### Vanna: hosted service shut down

- The repo is still archived. GitHub API on 2026-12-28 shows archived=true,
  last push 2026-02-02, about 23.8k stars. https://github.com/vanna-ai/vanna
- vanna.ai now says **hosted services have shut down**. The OSS library and docs
  remain for self-hosting. No date is given. https://vanna.ai

What this means: the attrition pattern from the August doc has finished. The
"freeze OSS, sell cloud" path ended with neither.

### Wren AI: an agent-served context layer and Ossie interchange

GitHub releases, verified via the API on 2026-12-28 (repo about 18.6k stars, up
from about 16.8k in August, multi-licensed by path):
https://github.com/Canner/WrenAI/releases

- **v0.15 (Sep 21):** cube `orderBy` through the CLI and the MCP `query_cube`
  tool; BigQuery ADC.
- **v0.16 (Oct 16):** StarRocks source.
- **v0.17 (Oct 27):** `wren context import/export ossie` (the OSI standard,
  renamed Apache Ossie), and import from an OpenMetadata catalog.
- **v0.18 (Nov 10):** serves a project-bound agent and a governed MCP through a
  shared context layer.
- **v0.19 (Dec 18):** Apache Pinot source, and the MCP server now refuses file
  and network readers. That is a hardening step toward Hermetic's posture.
  GenBI snapshots are served as Parquet with HTTP byte ranges.

What this means: Wren is now the open-source governed context layer that
agents call, with standards-based import from dbt, OpenMetadata and Ossie. It
remains the competitor to watch on the definitions axis.

### Native analysis in general assistants

- **Claude (Nov 10):** Claude Data, previously Claude Dashboards (beta since
  October), went GA alongside Sheets and Whiteboards (beta). It builds
  dashboards and data stories from connected sources (Redshift, BigQuery,
  ClickHouse; partners include Omni, Sigma, ThoughtSpot, PostHog). It has
  **certified queries** with a "certified" badge, per-dashboard refresh
  cadences, and **live sharing**, where viewers see only approved query
  results. It requires a data connector. [vendor]
  https://claude.com/blog/sheets-whiteboards-data
- **ChatGPT (Sep 10):** a Data agent in ChatGPT Work. It reads Redshift,
  BigQuery, ClickHouse, Databricks, Snowflake, MongoDB, Drive and SharePoint.
  It grounds on semantic layers (Genie Ontology, dbt, Snowflake Horizon, BI
  dashboards), enforces the connected account's row and column permissions, and
  builds editable, shareable, refreshable dashboards. The page does not say
  whether it runs code or where data is processed. [vendor]
  https://openai.com/index/put-data-to-work/
- **Gemini / Google Cloud:** BigQuery Conversational Analytics and its API went
  GA around July 2026, with AlloyDB, Cloud SQL and Spanner in preview. It is
  grounded in Knowledge Catalog, BigQuery Graph and the Looker semantic model,
  reachable through ADK and MCP, and a Looker Dashboard Agent is in preview.
  [vendor; exact GA date unverified]
  https://cloud.google.com/blog/products/data-analytics/conversational-analytics-in-google-data-cloud-in-q326 ·
  https://cloud.google.com/blog/products/data-analytics/new-data-agents-across-the-agentic-data-cloud

What this means: this is the biggest change of the half. A paid Claude or
ChatGPT seat now produces a shareable, refreshable dashboard over a warehouse.
Hermetic's MCP pitch ("give your agent an analyst") now competes with the
host's own feature. The surviving differences are rows never entering the
model (Claude Data's handling is not documented), arbitrary-Python statistics,
local files and open data, local models, and numerical verification.

### Databricks Genie

- **Nov 11:** second-generation, always-on Genie. It is autonomous and
  long-running, has subagents and a priority inbox, and is bounded by Unity
  Catalog and Unity Gateway approvals and budgets. Genie and Genie Ontology are
  GA. Ontology Manager, Genie Search and always-on Genie are "coming soon" to
  preview. The release contains no accuracy benchmark. [vendor]
  https://www.databricks.com/company/newsroom/press-releases/databricks-launches-new-always-genie-autonomous-ai-complex
- **Dec 2–4:** Genie Agents as subagents (beta), file analysis in UC volumes GA,
  and downloadable, shareable Artifacts (beta). [vendor]
  https://docs.databricks.com/aws/en/ai-bi/release-notes/2026

### Snowflake Cortex Analyst / Intelligence

- **Expedition, Nov 3:** Business Ontology extends semantic views with approved
  business definitions shared across agents (private preview). Also announced:
  Cortex AI Gateway governance and the CoCo and CoWork agents. [trade]
  https://siliconangle.com/2026/11/03/snowflake-expands-agentic-ai-platform-with-business-context-and-governance-tools/
- Snowflake Intelligence Artifacts, for saving and sharing analyses, are
  "generally available soon". [vendor, undated]
  https://itwire.com/business-it-news/data/snowflake-expands-snowflake-intelligence-and-cortex-code-to-power-the-control-plane-for-the-agentic-enterprise
- I found no specific Cortex Analyst changes since August. [unverified]

### NVIDIA Auto-Ontology (borrow ideas only, as already assessed)

The repo has about 21.1k stars and Apache-2.0. **v1.3.0** shipped Nov 24 and
**v1.4.0** on Dec 9 (inflated-aggregate and fan-out checks, empty-result
filter diagnosis, data-validated FK inference). **v1.5.0** shipped Dec 22: an
Oracle connector and a Microsoft Fabric connector. Each semantic FK records how
it was chosen. Joins not backed by the data are commented in the generated SQL
for the agent, and tables expose `data_backed`. Columns that hold no values are
recorded, and certification is refused for SQL that names missing tables (an
identifier check). https://github.com/NVIDIA/auto-ontology/releases

It is still a server platform (Helm, embeddings, chat model), not a competitor
for Hermetic's user. The v1.4/1.5 checks map one-to-one onto Hermetic's
warehouse gaps (§4).

### New open-source and local entrants (H2 2026)

- **dux** (DuckDB Labs, preview, Dec 16): a native macOS and Windows app that
  bundles DuckDB with a local Qwen 3.5 model through llama.cpp. The AI can only
  touch DuckDB. It plots with a Vega-Lite renderer and takes drag-in files and
  QuickLook previews. Called "open source"; the license is not stated in the
  post (a third-party review says MIT). The post does not say whether the model
  sees rows. Not mentioned: dashboards, warehouses, MCP.
  https://duckdb.org/2026/12/16/dux-preview · [3rd-party]
  https://www.promptquorum.com/power-local-llm/dux-review
- Activity check via the GitHub API, 2026-12-28: DB-GPT is active (about 20.5k
  stars). DataLine's last push was 2026-02-11, so it is stalling. PandasAI's
  last push was 2025-10-28, so it is frozen.
  https://github.com/eosphoros-ai/DB-GPT · https://github.com/RamiAwar/dataline ·
  https://github.com/sinaptik-ai/pandas-ai
- I found no other notable local-first open-source analyst launch in H2 2026.
  Small hobby projects exist (Ollama + DuckDB + Streamlit).

## 3. Capability matrix

Y = shipped; P = partial or preview; N = no; ? = unverified. Competitor cells
follow the sources in §2 and the August docs.

| Capability                                  | Hermetic                                   | Hex 4.0            | Julius             | Power BI / Fabric | ThoughtSpot        | Wren AI (OSS)       | Claude Data         | ChatGPT Data agent | Genie          | Snowflake Intel.      | dux             |
| ------------------------------------------- | ------------------------------------------ | ------------------ | ------------------ | ----------------- | ------------------ | ------------------- | ------------------- | ------------------ | -------------- | --------------------- | --------------- |
| Runs fully local / single-user              | **Y**                                      | N                  | N                  | N                 | P (customer cloud) | Y (self-host)       | N                   | N                  | N              | N                     | **Y**           |
| Open source                                 | **Y**                                      | N                  | N                  | N                 | N                  | Y                   | N                   | N                  | N              | N                     | Y (license ?)   |
| Local / BYO model                           | **Y** (MLX, llama.cpp, Ollama, Claude CLI) | N                  | N                  | N                 | N                  | Y                   | N                   | N                  | N              | N                     | Y               |
| Model never sees rows (by construction)     | **Y**                                      | N                  | N                  | ?                 | ?                  | P (SQL-bounded)     | ?                   | ?                  | ?              | ?                     | ?               |
| Arbitrary Python statistics in a sandbox    | **Y** (no network)                         | Y (hosted)         | Y                  | P                 | P (SpotterCode)    | N                   | ?                   | ?                  | P              | P                     | N               |
| Numbers traced to computation / audit       | **Y** (Verify, lint, audit)                | P (Inspect)        | N                  | N                 | P                  | P (SQL validity)    | P (certified)       | N                  | N              | N                     | N               |
| Semantic layer / metrics / glossary         | **N** (dbt descriptions + skills only)     | Y (Knowledge, dbt) | N                  | Y                 | Y                  | Y (MDL, Ossie)      | P (certified q.)    | Y (reads others')  | Y (Ontology)   | Y (Business Ontology) | N               |
| Table retrieval for big warehouses          | **N** (catalogs only)                      | Y                  | n/a                | Y                 | Y                  | Y                   | ?                   | ?                  | Y              | Y                     | n/a             |
| Pre-execution SQL identifier validation     | **N** (read-only gate only)                | ?                  | n/a                | ?                 | Y                  | Y (engine dry-plan) | ?                   | ?                  | ?              | ?                     | N               |
| Public / user-runnable answer-quality evals | **N**                                      | Y (Evals)          | N                  | N                 | ?                  | N                   | N                   | N                  | P              | ?                     | N               |
| Multi-step agent                            | Y (Investigate)                            | Y                  | Y                  | Y                 | Y (AgentSpot)      | Y                   | Y                   | Y                  | Y (always-on)  | Y                     | P               |
| Files + remote Parquet + data catalogs      | **Y** (STAC, Croissant, Data Package)      | P                  | Y (files)          | P                 | P                  | P (DuckDB)          | N (needs connector) | P (Drive)          | Y (UC volumes) | P                     | Y (local files) |
| Warehouse breadth                           | 7 + PG-wire (no MySQL, SQL Server, Oracle) | broad              | some               | broad             | broad              | 20+                 | several             | broad              | Databricks     | Snowflake             | N               |
| Persisted interactive dashboards            | Y                                          | Y                  | Y                  | Y                 | Y                  | Y                   | Y                   | Y                  | Y              | P (Artifacts)         | N               |
| Sharing                                     | Static single-file HTML                    | Links/apps         | Sites              | Workspace         | Links/embed        | WASM snapshots      | Live sharing        | Shared             | Shared         | Soon                  | N               |
| Scheduled refresh                           | Y (local cron)                             | Y                  | ?                  | Y                 | Y                  | ?                   | Y                   | Y                  | Y              | ?                     | N               |
| MCP server                                  | Y (17 tools, .mcpb, MCP Apps)              | Y                  | P (ChatGPT plugin) | Y                 | Y                  | Y                   | n/a (host)          | n/a (host)         | P              | Y                     | N               |
| Multi-user governance (RLS, SSO, audit)     | N (by design)                              | Y                  | P                  | Y                 | Y                  | Y                   | Y                   | Y                  | Y              | Y                     | N               |
| Signed installers                           | macOS Y, Linux n/a, **Windows N**          | n/a                | n/a                | n/a               | n/a                | n/a                 | n/a                 | n/a                | n/a            | n/a                   | ?               |

## 4. Gaps for Hermetic

### April gaps since closed (do not relist)

Checked against the README and code:

- Snowflake and Databricks connectors (`src/lib/warehouse/`)
- Edit-and-rerun
- Suggested follow-ups
- Pivot tables, with drill-through
- Scheduled local re-runs
- dbt description enrichment (`dbt-metadata.ts`)
- Input widgets: DatePicker, Slider, RangeSlider, ColorPicker and MultiSelect
  in `catalog-components/controls.ts`
- Static HTML export
- Smart narrative: grounded narrative and Verify
- The Tier-4 agentic gap (Investigate)
- Conditional visibility exists in the renderer (`src/spec/core/visibility.ts`),
  but it is not exposed as a composer or editing feature, so treat it as
  partial.

### April gaps still open

- Bookmarks (no implementation)
- R in the sandbox
- User pip installs (custom packages)
- Google Sheets ingestion
- REST/HTTP API as a source
- Anomaly auto-surfacing: only partial, through the anomaly-window sample
  skill, Investigate prompts and `data-sanity.ts`

None of these has moved up in competitive importance.

### Tier 1: fits local-first, cheap, high value

| #   | Gap                                                                                                                                                                                                         | Evidence                                                                                                                                                                                                            | Size                                                                                                                                                                                                           |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Table retrieval for warehouse SQL-gen.** Today every table and column goes into the prompt.                                                                                                               | README "What the model sees" (table and column names sent to generate SQL). Hex, Wren, Genie and Cortex all retrieve. Hermetic already has a per-question table picker for catalogs (`src/lib/manifest/select.ts`). | S–M: reuse the manifest selector for warehouse schemas, plus lexical or embedding scoring for more than 50 tables                                                                                              |
| 2   | **Planner sees only the first 12 tables and 12 columns per table.**                                                                                                                                         | `src/lib/llm/investigate-planner.ts:150-152` (`warehouse.slice(0, 12)`)                                                                                                                                             | S: feed the planner the same retrieved subset as #1                                                                                                                                                            |
| 3   | **Pre-execution identifier validation.** Check the tables and columns referenced in generated SQL against the introspected schema before the warehouse sees the query. Repair is currently post-error only. | `sql-guard.ts` is a read-only gate. Self-healing runs after the engine error. Wren dry-plans; Auto-Ontology refuses SQL naming missing tables (v1.5).                                                               | S–M: parse with the existing tokenizer and a per-dialect identifier resolver; feed misses into the existing repair loop (fewer billed failed queries on BigQuery)                                              |
| 4   | **Data-validated FK inference and fan-out checks.** Inference is name-only today.                                                                                                                           | `infer-relationships.ts` relies on naming heuristics only. Auto-Ontology v1.4/1.5 has data-backed FKs, fan-out and inflated-aggregate checks, and empty-result filter diagnosis.                                    | M: a bounded probe query per candidate FK (orphan rate and cardinality), marked `data_backed`; a lint for SUM over 1:N joins; empty-result diagnosis feeding the existing repair                               |
| 5   | **Lightweight local glossary / metric definitions.**                                                                                                                                                        | No semantic layer. Every competitor in §2 now grounds on one. Skills already carry definitions and helper code.                                                                                                     | M: a `data/metrics.yml` (name, SQL or pandas expression, grain, filters) injected like dbt descriptions and enforced by the critic. Importing dbt semantic models or Ossie would make it standards-compatible. |
| 6   | **Windows code-signing.**                                                                                                                                                                                   | README Platform support and the September post                                                                                                                                                                      | S in engineering, high in friction (Azure Trusted Signing)                                                                                                                                                     |

### Tier 2: bigger lifts, still local-first

| #   | Gap                                                               | Evidence                                                                                                 | Size                                                                                                                                                                                                  |
| --- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 7   | **Public answer-quality benchmark and user-runnable evals.**      | README Known limitations. Hex ships Evals with reasoning rubrics. Goldens pin behavior, not correctness. | L: a curated question set over public data (BigQuery public datasets, Overture, sample CSVs) with reference answers, plus a `hermetic eval` CLI that reuses replay infrastructure; publish the scores |
| 8   | **Semantic-model import (dbt semantic layer, Ossie, Cube).**      | Hex (Dec 17) and Wren (v0.17) both import through Ossie                                                  | M–L, after #5                                                                                                                                                                                         |
| 9   | **Warehouse breadth: MySQL, SQL Server, Oracle.**                 | `src/lib/warehouse/` has none of them. Wren lists 20+; Auto-Ontology added Oracle and Fabric.            | M per connector                                                                                                                                                                                       |
| 10  | **Close the documented WASM `/api` reachability gap.**            | README Sandbox runtimes "Known gap"                                                                      | M                                                                                                                                                                                                     |
| 11  | **Remaining April items: Google Sheets, REST source, bookmarks.** | April doc. Unchanged pressure.                                                                           | M each                                                                                                                                                                                                |

### Tier 3: needs a team or hosted mode (unchanged stance)

Live sharing with approved-query viewers (Claude Data), multiplayer agents
(AgentSpot), RLS/SSO/audit, a curated knowledge graph with a curator agent
(Hex), always-on background agents with an inbox (Genie), Slack delivery, and
embedding. Static HTML export plus local scheduling remains the single-user
answer.

## 5. Where Hermetic is ahead

1. **Row-blind arbitrary computation.** The model writes Python statistics and
   never sees rows. Results reach the composer as schemas and placeholders
   (README "What the model sees"). Wren stays blind by staying inside SQL. The
   hosted assistants do not document a row boundary at all.
2. **Numerical verifiability.** Narrative figures bind to declared findings, the
   lint battery and repair pass run on every analysis, the Verify record is
   exportable, and an adversarial audit is one click away. MCP also exposes
   `verify_narrative` and `audit_analysis`. Competitors certify queries (Claude
   Data) or rank knowledge (Hex). None checks the shipped prose against what
   was computed.
3. **Statistics as total functions.** The regime matrix enforces sentinel-zero
   exclusion, count-weighted trends and Kruskal dispatch inside the claim
   functions. No competitor documents anything comparable.
4. **Network isolation as a proven constant.** `--network none`, an L7
   allowlist proxy, and a CI exfiltration canary. Wren only added "refuse
   file/network readers on MCP" in December.
5. **Open data at planet scale without a warehouse.** STAC, Croissant, Data
   Package and file-list catalogs, plus remote Parquet over byte ranges. dux is
   local-files-only; the hosted tools need a connector.
6. **Durability of the open-source promise.** Vanna's hosted service shut down,
   PandasAI is frozen, and DataLine is stalling. Hermetic has no seat-based
   cloud product to protect.
7. **Agent-neutral MCP with local models.** Host-agnostic, works with a local
   MCP client, and ships as a one-file `.mcpb` with inline MCP Apps dashboards.
   It does not depend on one vendor's assistant.

Be honest about the limits. These leads only matter to users who care about
privacy, rigor or open data. For a team already on Snowflake or Databricks
with a paid Claude or ChatGPT seat, the built-in dashboard features are now
"good enough" and far easier to adopt.

## 6. Top 5 recommendations

1. **Ship warehouse table retrieval and remove the 12-table cap (#1, #2).** It
   reuses `manifest/select.ts`, is the cheapest fix with the largest effect on
   real warehouses, and also cuts token cost.
2. **Add pre-execution identifier validation and data-backed joins (#3, #4).**
   Borrow Auto-Ontology's v1.4/1.5 checks: refuse SQL that names missing
   identifiers, mark joins not backed by data, flag fan-out inflation, diagnose
   empty results. These extend Hermetic's verification identity down into SQL,
   which is where competitors are weakest at showing their work.
3. **Ship a local `metrics.yml` glossary enforced by the critic (#5), then
   Ossie/dbt-semantic import (#8).** This puts Hermetic into the context-layer
   conversation without a server. The enforcement angle ("definitions the
   reviewer checks") differs from everyone else's retrieval-only approach.
4. **Publish an answer-quality benchmark and a `hermetic eval` command (#7).**
   "Verifiable" without a published correctness number is now a weaker claim
   than Hex's Evals. Use public datasets so anyone can reproduce it.
5. **Reposition the MCP story against Claude Data and the ChatGPT Data agent.**
   Lead with what those features do not document: rows never reach the model,
   network-isolated Python, traced numbers, local models, and files or open
   catalogs with no warehouse connector. Sign the Windows installer (#6) so the
   desktop download is not the weakest first impression.

## Sources (primary, consolidated)

Hex: https://hex.tech/blog/category/product/ · https://learn.hex.tech/changelog —
Fabric: https://learn.microsoft.com/en-us/fabric/data-science/data-agent-foundry-fabric-iq —
ThoughtSpot: https://www.thoughtspot.com/press-releases —
Vanna: https://vanna.ai · https://github.com/vanna-ai/vanna —
Wren: https://github.com/Canner/WrenAI/releases —
Claude: https://claude.com/blog/sheets-whiteboards-data —
OpenAI: https://openai.com/index/put-data-to-work/ —
Google: https://cloud.google.com/blog/products/data-analytics/conversational-analytics-in-google-data-cloud-in-q326 —
Databricks: https://www.databricks.com/company/newsroom/press-releases/databricks-launches-new-always-genie-autonomous-ai-complex · https://docs.databricks.com/aws/en/ai-bi/release-notes/2026 —
Snowflake: https://siliconangle.com/2026/11/03/snowflake-expands-agentic-ai-platform-with-business-context-and-governance-tools/ —
NVIDIA: https://github.com/NVIDIA/auto-ontology/releases —
dux: https://duckdb.org/2026/12/16/dux-preview.
GitHub star counts and archive status were read from the GitHub API on
2026-12-28.
