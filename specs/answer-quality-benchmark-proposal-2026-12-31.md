# Proposal: a published answer-quality benchmark and `hermetic eval`

> Date: 2026-12-31 · Status: PROPOSAL — needs the decisions in §8
> Supersedes the parked TODO in `specs/answer-quality-evals-wip-2026-08-05.md`
> (its design points are kept; this adds scope, scoring, phasing and cost).
> Origin: landscape refresh 2026-12-28, recommendation 4.

## 1. Why now

Hermetic's pitch is "verifiable". Today that is a property of the
architecture: rows never reach the model, numbers bind to declared findings,
Verify and the audit check the prose. It is not a number anyone can check.
Hex now ships Evals with reasoning rubrics, and every hosted competitor
quotes accuracy on its own semantic layer. A verifiable analyst without a
published correctness score is the weaker claim.

What exists, and why none of it is an eval:

| Have                                        | Measures                                    | Why it is not an eval                                                   |
| ------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------- |
| Golden transcripts (`test-fixtures/golden`) | Byte-identical behavior under replay        | Breaks on any variation; says nothing about whether the answer is right |
| Per-run gates (verify, lint, review gate)   | Internal consistency of one run             | A run can be consistent and wrong                                       |
| `scripts/batch-eval.mjs`                    | Audit-finding clusters for one question × N | One question at a time; audit verdicts, not correctness                 |

## 2. What the benchmark should claim

One sentence, published per release:

> On _N_ questions over public data with known answers, Hermetic _version_
> with _model_ got _X%_ right (±*spread* over 3 runs), at _$Y_ per question;
> _Z%_ of its narrative numbers traced to a computation.

Two numbers, kept separate on purpose:

1. **Correctness:** is the answer right?
2. **Faithfulness:** does the prose say only what was computed?

Competitors publish at most the first. The second is where Hermetic is
already ahead and nobody measures it.

## 3. The corpus: four suites, cheapest first

| Suite                  | Data                                                                                                       | Ground truth                                                     | Size        | Cost to build |
| ---------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ----------- | ------------- |
| **A. Planted facts**   | Synthetic CSVs from a seeded generator in the repo                                                         | The generator plants each answer, so it is known by construction | 40–60 q     | Low           |
| **B. Metamorphic**     | The 14 `test-specs/data` CSVs                                                                              | None needed: invariants between paired runs                      | 15–20 pairs | Low           |
| **C. Public external** | A licensed subset of a published data-agent benchmark (candidates: DABstep, QRData, DA-Code)               | The benchmark's own reference answers                            | 50–100 q    | Medium        |
| **D. Warehouse**       | TPC-DS at scale factor 1 in a local Postgres container (24 tables, above the 20-table selection threshold) | Reference answers computed by DuckDB over the same data          | 20–30 q     | Medium        |

**A. Planted facts** (factoid tier). A generator writes CSVs with known
answers and with the traps the review gate already knows about:

- average-of-averages bait
- mixed grain
- rows that must be excluded
- realistic mess: nulls, encoding junk, duplicate keys

The generator is seeded and committed, so anyone can regenerate the data
byte for byte. This is the cheapest high-signal suite, and its traps are
exactly the failures Hermetic claims to prevent.

**B. Metamorphic** (label-free; resists overfitting to the corpus):

- shuffling the rows leaves the answer unchanged
- renaming columns leaves it unchanged
- scaling a unit by 1000 scales it by 1000
- filtering the CSV first gives the same answer as stating the filter in the question

Pairs are scored on agreement, so no reference answer is needed.

**C. Public external.** This is the only suite that allows comparison with
other tools, because others report on these benchmarks. Before choosing one,
check its license (redistribution of questions and data) and whether it is
likely in models' training data. Prefer a benchmark with exact-answer tasks
over open-ended ones.

**D. Warehouse.** TPC-DS gives a free, reproducible, multi-table warehouse
with no billing:

- It exercises the SQL path end to end, including PR #274's table selection,
  identifier check and fan-out check, on a schema big enough to trigger them.
- Questions are written in plain language, adapted from TPC-DS query intents.
- Reference answers come from running reference SQL in DuckDB.
- BigQuery public datasets are a later option: queries bill the runner's
  project, so they are not the default.

Exploratory questions ("what drives churn?") have no single right answer. They
are scored on method and faithfulness only (§4), and are never counted in the
correctness number.

## 4. Scoring

**Correctness reads the run's structured output, not the prose.** Every run
already produces declared findings and result values with names, numbers and
methods. Each case declares what a right answer looks like:

```yaml
id: planted-saas-007
suite: planted
data: generated/saas_mrr_seed42.csv
question: "Which plan had the highest net revenue retention in 2025?"
expect:
  kind: label # number | label | ranking | set
  value: "Pro"
  tolerance: null # numbers: absolute or relative
  must_be_headline: true # the primary finding, not just present somewhere
traps: [avg_of_avgs]
```

The scorer looks the expected value up in the run's declared findings and
results:

- **right:** the value is there, and it is the headline when
  `must_be_headline` is set
- **wrong:** a conflicting value is the headline
- **missing:** the run finished but no value of that kind is present
- **failed:** the run errored

These four outcomes are reported separately. "Failed" and "wrong" are
different problems and must not be merged.

**Faithfulness** reuses `verify_narrative` and the audit, which already run
per analysis:

- the share of narrative numbers bound to a computation
- unbound claims per run
- high-severity audit findings per run

No free-reading LLM judge. Where a rubric is unavoidable (method checks on
exploratory questions), the judge must cite the run's computed artifacts for
every point it scores (the August WIP's grounded-judge rule).

**Variance.** Every case runs 3 times. Report the mean and the spread, and
flag cases that are right in some runs and wrong in others. Those flaky
cases are the most useful output for engineering.

## 5. `hermetic eval`

A CLI subcommand on the existing harness (`src/cli/main.ts` already drives
`runAskQuery` with no Next.js server):

```
hermetic eval <suite-dir> [--reps 3] [--model <id>] [--budget-usd 60] [--out evals/<stamp>]
hermetic eval score <out-dir>   # re-score saved runs, no LLM calls
```

- **Live LLM by default.** Generation quality is what is being measured, so
  evals cannot run under replay.
- **Replay for re-scoring.** The run records every LLM exchange (the
  existing record mode), so `score` re-scores saved runs offline. Someone
  checking a published result can re-score the published run bundle for
  free, and only pays to reproduce the generation.
- **Sequential, with a budget.** The sandbox and the CLI session are shared,
  as `batch-eval.mjs` already assumes. The run stops when it hits
  `--budget-usd`, using the existing cost accumulator.
- **Output:** `results.json` (per case, per rep), `report.md`, and the
  results dashboard rendered by Hermetic itself (dogfooding, as the WIP
  proposed).
- **Users can point it at their own suite directory** with the same case
  format. This is the user-runnable half of the recommendation: a team can
  score Hermetic on its own questions before trusting it.

## 6. Cost and cadence

Assume about $0.35 per question with the default Claude models (the
August estimate). The local-model run costs nothing.

| Suite | Questions | × 3 reps | ≈ Cost per full run                         |
| ----- | --------- | -------- | ------------------------------------------- |
| A     | 50        | 150      | ~$50                                        |
| B     | 20 pairs  | 120      | ~$40                                        |
| C     | 75        | 225      | ~$80                                        |
| D     | 25        | 75       | ~$30 (no warehouse billing; local Postgres) |

- **Pre-release:** suites A, B and D, about $120. Run them on the Claude
  CLI transport (subscription) where possible.
- **Quarterly:** suite C plus the local-model run, published.
- **Never per push.** CI keeps goldens for regressions; evals are a release
  gate, not a unit test.

## 7. Phases

| Phase | Deliverable                                                                    | Size | Exit criterion                                                              |
| ----- | ------------------------------------------------------------------------------ | ---- | --------------------------------------------------------------------------- |
| P0    | Case format, scorer and `hermetic eval` over local CSVs; suite A with 30 cases | M    | A first baseline number, and the scorer agrees with hand-grading on 20 runs |
| P1    | Suite B metamorphic pairs                                                      | S    | Invariant failures are triaged into bugs or accepted variance               |
| P2    | Suite D: TPC-DS in Postgres, questions and DuckDB reference answers            | M    | A warehouse baseline; PR #274's selection measured with it on and off       |
| P3    | Suite C: license check, subset, adapter                                        | M    | A number comparable with published results                                  |
| P4    | Publish: results page per release, run bundles, method notes; pre-release job  | S    | v0.6 release notes carry the number                                         |

P0 is the commitment. P1 to P4 each stand alone.

**Validation of the scorer itself.** Before publishing anything, hand-grade
20 runs and compare them with the scorer. Publish the agreement rate. A
correctness number from an unvalidated scorer is the same unverified claim
this work exists to replace.

## 8. Decisions needed

1. **Publish failures too?** Recommendation: yes. Publish the per-case
   outcomes, including wrong and failed runs. A curated headline number
   looks like marketing; a full table looks like evidence.
2. **Which models to publish.** Recommendation: the default Claude model and
   one local model, because local-model support is part of the pitch.
3. **Budget ceiling** per pre-release run: about $120 proposed.
4. **The external benchmark for suite C**, after the license and
   contamination check.
5. **Warehouse suite on TPC-DS locally, or BigQuery public data.**
   Recommendation: TPC-DS locally. It is free, reproducible, and needs no
   cloud account.

## 9. Risks

- **Overfitting to the corpus.** Prompts get tuned until the suite passes.
  Mitigations: the metamorphic suite, a held-out half of suite A that is
  never looked at while tuning, and rotating the generator's seeds per
  release.
- **The scorer is lenient where it should be strict.** "The value is present
  somewhere" rewards runs that bury the answer. Mitigation:
  `must_be_headline` is on by default for factoid cases.
- **The synthetic data is too clean.** The generator must inject mess, and
  suite C is the real-data counterweight.
- **Judge and model drift.** Pin model ids in every published result, and
  re-baseline when a default model changes.
- **Cost creep.** The budget flag is hard and the run stops at it. Never per
  push.
