# promptfoo: Results that quietly vanished from the table

<!-- cover:start -->
## At a glance

promptfoo tests prompts against several AI models and shows the answers in a table, one column per model and prompt. PR 7544 fixed a real column-numbering bug, but it looks up each result's column by a key built from the model's label and the prompt's id, and neither is unique. When two models share a label, both results land in the same column and one silently disappears from the table. Shipped 8 Feb 2026, fixed 25 Jul 2026 (PR 10208). **Data integrity, SQL.** Control case: HEAD introduced the defect.

![What goes wrong](diagrams/issue-flow.svg)

## What the recordings show

Every call, query and exception below is from the AppMap recordings committed in this folder. The boxes quote the source line behind each step. Drawn with the `appmap-diagram` skill from getappmap/skills; the notes behind them are in [`diagrams/`](diagrams/), so they can be drawn again.

**Before** (BASE `3697c4f31`): each run's column comes from a running counter; the two results are stored in columns 0 and 1.

![sequence-base](diagrams/sequence-base.png)

**After** (HEAD `0f4ae8469`): the column is looked up by label + prompt id; both providers share the key, so both results are stored in column 1.

![sequence-head](diagrams/sequence-head.png)

## Reproduce it

```sh
./reproduce.sh            # rebuild both commits and compare the committed recordings
RECORD=1 ./reproduce.sh   # also re-run the tests and re-record
```

Full requirements and steps: [Reproduce the review](#reproduce-the-review).

---
<!-- cover:end -->

track          control, known defect, HEAD introduced it; replayed as if reviewing the PR
    upstream       promptfoo/promptfoo
    what it is     Tool that tests prompts against many AI models and tabulates the results
    stack          TypeScript, Node 22, vitest, express, Drizzle over better-sqlite3 (SQLite)
    BASE           3697c4f31   the commit before the bug
    HEAD           0f4ae8469   the commit that introduced it (pull request 7544)
    bug shipped    8 Feb 2026
    bug fixed      25 Jul 2026 (pull request 10208)
    in production  About five and a half months
    taxonomy       lp1-015, unnamed in the taxonomy

The review of HEAD against BASE is in [REVIEW.md](REVIEW.md). It is written as the
review the pull request would have received before merge. This case was produced with
the six-stage protocol in [../PROTOCOL.md](../../PROTOCOL.md), and this file has one
section per stage, in the order the stages happened.

## What the application does

promptfoo runs the same prompts against several AI model configurations (providers) and
lays the answers out in a table, one column per provider and prompt pair, one row per
test case. Results are written to a SQLite database as they arrive, and a local web
server reads them back for the browser view. People use it to compare models and to catch
regressions when a prompt changes.

## Stage 1. Know where the bug is

Pull request 7544 set out to fix a real defect: when a test case restricted itself to
some providers, a running counter assigned the wrong column number to the results that
did run. The change replaced the counter with a lookup. It builds a map from a key, the
provider's label joined to the prompt's id, to the column number, and looks each
scheduled run's column up in that map. It also made the rate limiter honor a retry-after
header only when the response really was a rate limit.

Neither part of the key is unique. Two providers may carry the same label, or the same
provider may be listed twice, and two prompts with the same label get the same id. Two
results that share a key are written under the same column number. The database stores
both rows, so nothing errors. The table shows one column empty and the other holding
only whichever result arrived last. That is the bug. This knowledge chose the case and,
at the end, judged the result. It did not go into stage 2.

## Stage 2. Build the baseline on BASE

Everything in this stage was decided from the application and its stack, not from the
bug. The work is the `appmap-setup` skill followed by the `appmap-gold-traces`
bootstrap, run on the branch `appmap-base` at 3697c4f31.

### Recording depth

- The recorder is appmap-node 2.26.3, run through `npx appmap-node npx vitest run`. It is
  not a project dependency. Recordings land in `tmp/appmap/vitest/`, one per test.
- `appmap.yml` records everything under `src/` in full. That is the application: the
  evaluator, the models over the database, the server and its routes, the scheduler.
- Fifteen small helpers are excluded so a recording is structure rather than
  repetition: token arithmetic, environment readers, logger internals, two recursive
  blob scanners, per-field JSON guards, an assertion helper, and the seven per-field
  functions of the secret redactor (its entry point stays visible). Every exclusion carries a
  one-line reason in `appmap.yml`. The largest evaluator recording went from 1,624 events
  and 631 KB to 470 events and 305 KB.
- The persistence layer is where results are decided, so the setup tried to record it
  below the application's own models. Five configurations were tried: `module:
  better-sqlite3` shallow, `module: drizzle-orm/better-sqlite3` shallow, `path:
  node_modules/drizzle-orm` shallow, `path: node_modules/drizzle-orm/sqlite-core` in
  full, and `path: node_modules/better-sqlite3` in full. None recorded a single event.
  vitest loads dependencies with a native ESM import, which appmap-node's module hooks
  (they wrap `require`) never see. Database work is therefore visible through the
  application's own code: `Eval.create`, `Eval.addPrompts`, `Eval.addResult`,
  `EvalResult.createFromEvaluateResult`, `getDb`, and one `DrizzleLogWriter.write` per
  SQL statement, whose parameter is the statement text. There are no SQL events. This is
  a recorder limit, stated here and again in the review.
- HTTP is captured by appmap-node's built-in hook. Every server test, which drives the
  express app with supertest, records the request served and the request supertest made.
- Labels, the names the review reasons from, were attached to the decisions the stack
  has: `crypto.digest` on `sha256` (the hash that turns a prompt label into a prompt
  id), `security.authentication` on `validateAndSetApiToken` (sends the API key to
  Promptfoo Cloud), `secret` on `getApiKey`, `sql.sanitize` on `escapeJsonPathKey` and
  `buildSafeJsonPath` (escape user field names before they enter a SQL JSON path),
  `security.input_validation` on `isValidMediaKey` (refuses a malformed media key), and
  `security.redact` on `sanitizeObject` (strips secrets before logging). The labels live
  in `appmap.yml` under `functions:`, by function name. They were first written as
  `// @label` comments in the source, the form the config skill documents, and none
  appeared in any recording: vite strips ordinary comments before appmap-node parses the
  code under vitest. The comments were dropped and the config form used.

### Two changes for determinism

A gold trace has to record the same way twice. Two things stopped that here, and both
fixes live where the record command is defined:

- vitest runs test files in parallel forks. Two appmap-node workers then race for the
  same process-recording file under `tmp/appmap/process/`, and one run fails with
  ENOENT. The manifest passes `--no-file-parallelism`, with `--sequence.shuffle=false`
  because the project shuffles test order on purpose.
- supertest starts the app on a random port for each request, and appmap-node records
  supertest's own request with that port in its URL. Every server trace differed from
  its previous run by nothing but the port. A twelve-line shim in `vitest.setup.ts`
  makes a server asked for port 0 listen on a fixed port instead, and only when the
  manifest's `record_env` sets `GOLD_TRACE_FIXED_PORT`. Without that variable the shim
  does nothing.

### The database

promptfoo's production database is a SQLite file, driven by better-sqlite3 through
Drizzle. Its tests set `IS_TESTING`, and the same driver opens an in-memory SQLite
database instead. That is the same engine and the same driver as production, so no
container was needed and none was used. What the in-memory database cannot show: WAL
journal mode and its checkpoint on close, the migration of an existing file, and two
processes writing the same file. None of those is on the path this change touches.

Remote services are mocked. The evaluator tests use a fake provider object whose
`callApi` returns a fixed answer. The login test added here replaces the one call to the
cloud API. The project has no contract test, recorded fixture, or schema check that its
mocks match the real services. It has a separate integration configuration
(`vitest.integration.config.ts`) whose tests call real providers with real keys, and
those were not run here.

### Coverage

Fifteen entries, chosen one subsystem at a time, each confirmed with the engine's
`discover` and measured with `check --record` before it was kept. The full list with a
summary per entry is `files/base/gold_traces/manifest.yaml`.

Eleven came from the project's own tests:

- Evaluation, four traces from `test/evaluator.test.ts`: `evaluate with multiple
  providers` (the ordinary multi-provider run), `evaluate with test-level providers
  filter using wildcard` (a test case restricts its providers, the skipped branch of the
  provider gate, chosen because it is the smallest of the project's three provider filter
  tests, 330 events against 802), `evaluate with allowed prompts filtering` (the skipped
  branch of the prompt gate, the only trace that runs `doesPromptRefMatch`), and
  `evaluate with provider error response` (the error row). `check` reports that the
  error trace runs no function the multi-provider trace does not. It is kept because it
  drives the error branch inside those functions, and the manifest says so.
- Result storage, two traces from `test/models/eval.test.ts`: `should delete an
  evaluation` (the cascade delete) and `should use parameterized queries for filter
  values` (a filter value full of SQL metacharacters reaches the query through the two
  `sql.sanitize` functions and a bound parameter).
- Server API, four traces: `GET /api/eval/:id/table` from
  `test/server/routes/eval.filteredMetrics.test.ts` (the read path the browser view uses),
  the rating override `POST /api/eval/:evalId/results/:id/rating` from
  `test/server/eval.test.ts` (the write path), the 404 for an unknown evaluation from the
  same file, and the 400 for a body that fails schema validation from
  `test/server/routes/providers.test.ts`.
- Scheduler, one trace from `test/scheduler/providerRateLimitState.test.ts`: `should
  update state from rate limit headers`. It has the shape of a unit test, no SQL and no
  HTTP, and is kept because the evaluation traces never see a provider header (their
  providers are fakes), so this is the only trace of the header decision.

Four were added at stage 2 as ordinary coverage, because the project had no test for two
routes where a careful team writes refusals:

- `test/server/routes/media.test.ts`: `GET /api/media/:type/:filename` refuses a key
  that is not an allowed type and a hash-named file (400, at `isValidMediaKey`, before
  storage is touched), and answers 404 for a well-formed key that does not exist.
- `test/server/routes/user.test.ts`: `POST /api/user/login` refuses a request with no
  API key (400, and the cloud is never called) and refuses a key the cloud rejects (401,
  nothing stored). The cloud call is mocked.

Candidates measured and not taken: `should create and persist an EvalResult` (runs
nothing the evaluation traces do not), the scheduler's `should detect rate limit from
HTTP 429 status` (eight events), `evaluate with test-level providers filter` (802
events, the wildcard sibling covers the same branch at 330), the model test of
`getTablePage` (920 events, the server route covers the same read at 544 with HTTP), and
the CLI command tests (`test/commands/eval.test.ts` mocks 122 modules and records nothing
of the application).

`check --record` recorded the set twice and found it stable. `update` seeded fifteen
baselines, sanitized. The commits are listed at the end.

## Stage 3. Apply the change

The setup commits were cherry-picked onto `appmap-head` at 0f4ae8469 with no conflicts.
`check --record` recorded the same fifteen entries with the same config and found them
stable. `update --dry-run` reported: would bless 0, unchanged 15. Nothing was added.

## Stage 4. Review the drift and the coverage

`appmap-review compare` of BASE against HEAD: 0 changed, 0 new, 0 removed. No SQL
difference, no API difference, no scanner finding.

The diff touches two functions. `covers` says both are run by baselines:
`Evaluator._runEvaluation` by all four evaluation traces, and
`ProviderRateLimitState.updateFromHeaders` by the scheduler trace. The call shape of
neither moved, for two different reasons:

- `test/evaluator.test.ts` replaces the prompt id function (`generateIdFromPrompt`) with
  a stub for the whole file. The change adds two calls to that function inside the
  scheduling loop, and a stub is not application code, so the recordings of those four
  traces cannot contain the added calls. The change's own two new tests are in the same
  file and are blind the same way.
- `updateFromHeaders` gained a parameter. Its caller, its callees, and their order are
  the same on a successful response.

Which important behaviors does the change touch that no unit or integration test
covers? Written down before anything was added:

1. Column lookup by key, with the real prompt id derivation. Every test that reaches the
   lookup stubs the id function.
2. Column lookup when the key is not unique. The key is a provider label joined to a
   prompt id, and neither is unique by construction. The project's own `evaluate with
   multiple providers` passes the same provider object twice, so it already drives the
   colliding case, and asserts nothing about columns.
3. The skip on a lookup miss. No test. It cannot be reached while the map and the loop
   build the key the same way.
4. Retry-after honored only when the response was rate limited. The change adds two unit
   tests for it on HEAD. Nothing records them, and BASE has no test for the branch.
5. The path from an evaluation to the table a person reads, with more than one provider.
   The evaluation traces stop at the summary and never call `Eval.getTable`.

## Stage 5. Go deep on those areas, on both branches

Recording depth could not be widened below the application's models (see stage 2), so
the widening is in the tests: a new file, `test/evaluator.columns.test.ts`, that uses
the real prompt id function and the built-in echo provider, writes to the database,
and reads the table back through `Eval.getTable`. It has four tests and is committed on
both branches with identical content.

| Test | BASE | HEAD | Role |
| --- | --- | --- | --- |
| runs both providers that share a label and reads both results back through the table | pass | pass | gold entry on both branches. Asserts counts and table shape only, so it is green on both and its recording can be compared |
| stores one result per provider under its own column when two providers share a label | pass | fail | regression test. HEAD stores columns `[1, 1]`, BASE `[0, 1]` |
| stores one result per prompt under its own column when two prompts share a label | pass | fail | regression test, the prompt-side twin. Same failure |
| stores the result under the second column when a test-level filter skips the first provider | fail | pass | gold entry on HEAD only. This is the defect the pull request fixed, confirmed |

A gold trace is a green test, so the two regression tests are not manifest entries. They
are the tests the review asks the author to keep.

One more entry was added on HEAD only, from the change's own tests: `should not call
markRateLimited for successful responses with retry-after headers`, the refused branch
of the retry-after decision (behavior 4). `discover` showed it runs
`SlotQueue.scheduleResetProcessing`, which no earlier trace runs. It does not exist on
BASE and would fail there.

Behavior 3 got no test. It is unreachable with the code as written, and the review
reports it from the source alone.

`check --record --only` on the new entries was stable on both branches. `update --only`
seeded them. Committed as "gold update" on both branches.

## Stage 6. Compare and review

`appmap-review compare` with the final entries: 1 changed, 2 new, 0 removed. The changed
trace is the shared-label evaluation. Its recording on HEAD has exactly eight more
events than on BASE: two calls to `generateIdFromPrompt`, each calling `sha256`, inside
the scheduling loop, one per provider. Their return values are sanitized to tokens, and
the two tokens are equal, so the recording says both providers hashed to the same prompt
id. The two new traces are the filtered-first-provider column and the retry-after
refusal. Nothing else moved. The full review is [REVIEW.md](REVIEW.md).

**Which stage made the bug visible.** Stage 5. The stage 2 baseline alone would not have
flagged it. Fifteen traces recorded on HEAD with the same config had the same digest as
on BASE, even though one of them drove the exact scenario, the same provider twice, that
the bug turns on. The recording could not show the added lookup because the project's
evaluator tests stub the function the lookup calls, and it could not show the collision
because a column number is a value, not a call, and the SQL insert that carries it is not
captured. It took a test that uses the real id function, and that test flagged the bug
twice: its gold trace changed in the compare, and its two column assertions fail on HEAD.

## What changed from the previous version of this case

The previous version of this folder was produced before the protocol was written. It
recorded three baseline traces, one of which was a focused shared-label test written
with the bug in view, and it reported that the review would have flagged the change. This
version separates the stages. The stage 2 baseline is fifteen traces chosen from the
application's routes, flows and refusals, and it is stated plainly that this baseline
did not move on HEAD. The shared-label test is now a stage 5 test, proposed from the
drift review and the diff, with a prompt-side twin, and both regression assertions are
in the repository on both branches. Labels were added, two determinism fixes were made
to the record command, and two negative server tests the project lacked were added at
stage 2.

## What is in this folder

    REVIEW.md          the AppMap behavioral review, findings first, with setup notes at the end
    files/base/        every file the setup added or changed on top of BASE: appmap.yml, the
                       manifest and sixteen sanitized baselines, the four test files, the
                       vitest setup shim, .gitattributes, .gitignore and CLAUDE.md
    files/head/        the same on top of HEAD, with eighteen baselines
    reproduce.sh       rebuilds both branches in ./repo and runs the comparison

Sanitization replaces every captured parameter and return value with a token. It keeps
object property names, so two fixture labels from the column tests (`chat-model`,
`echo:fast`) appear in the shared-label baselines as property names of a conversations
map and a metrics map. They are test fixtures, not real values.

Nothing here is sent to the upstream project. The files only add recording
configuration, tests and gold traces on top of two of its existing commits, in a local
clone.

## Reproduce the review

Needs git, Node 22, npm, the AppMap CLI at `~/.appmap/bin/appmap` (3.201 or newer, the
IDE extensions install it there) or `appmap` on PATH, and the skills from
getappmap/skills (the script clones them next to this folder if absent).

    ./reproduce.sh              rebuild the branches and compare the committed gold traces
    RECORD=1 ./reproduce.sh     also install, re-record every gold trace on both branches,
                                bless, and then compare

No database service is needed. To change what is recorded, edit `files/head/appmap.yml`
(and the same file under `files/base/`), or the manifest under `gold_traces`, and run the
script again with `RECORD=1`. The engine's commands are documented in
`skills/appmap-gold-traces/SKILL.md`.

## The commits the setup made

On `appmap-base`, from 3697c4f31:

    7cb024102 chore(appmap): add recording config
    cfcf43cc0 chore(appmap): exclude noisy leaf helpers from recordings
    66dd6af7d chore(appmap): label hash, credential, SQL-safety, input-validation and redaction functions
    fafa9ccf5 chore(appmap): add gold-traces manifest with the vitest record commands
    377b53547 chore(appmap): record test files serially and pin the test server port while recording
    1e83cde23 chore(gold-traces): establish baseline
    b00d5342f chore(gold-traces): gold update for the column lookup change (#7544)

On `appmap-head`, from 0f4ae8469, the first six cherry-picked as d176ac201, 3a1957d7b,
ebcefb269, 1be61f7de, d47319f18, af341f7ce, and then:

    9a433ebce chore(gold-traces): gold update for the column lookup change (#7544)

Repositories, commits and pull request numbers are named. The people who wrote them are
not.

Copyright 2026 Elizabeth Lawler. CC BY 4.0.
