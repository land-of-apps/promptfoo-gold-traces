# AppMap Behavioral Review - results column lookup by provider label and prompt label, second entry: the same change reviewed with SQL captured (promptfoo #7544)

**Revisions:** `appmap-head-sql` (b6c33abd5) vs `appmap-base-sql` (b213680ea) · **Date:** 2026-09-15 ·
**Commits:** `0f4ae8469` fix(eval): correct promptIdx alignment with test-level filtering (#7544) (plus, on both branches, the recording setup and gold-trace commits listed under Setup notes)

> ⚠️ **How this review works.** Gold traces are recorded test runs that show which functions and
> database statements each test actually executes. Three such recordings were made on the base
> revision and committed. The same tests were re-run on the head revision and the new recordings
> were compared with the base ones, ignoring timings and captured values, so every reported change
> is a real difference in what ran. This is the second review of the same change. The first review
> (promptfoo-non-unique-column-key.md) had no SQL in its recordings because the recorder had no hook
> for the `better-sqlite3` driver promptfoo uses through Drizzle. This run uses a local build of
> appmap-node with such a hook, so every statement Drizzle runs now appears as an SQL event with
> its statement text. Two caveats apply to everything below. First, the gold set is still the
> first baseline for the repository, three traces on base and four on head. Second, the hook
> records the statement text as the driver prepared it, with `?` where a value is bound, and it
> does not record the bound values. The number written into the `prompt_idx` column is such a
> value, so it is not in any recording.

## What the change does

promptfoo runs each prompt against each configured AI provider and shows the results as a table
with one column per provider and prompt pair. A test case can say "only run me on these
providers" or "only with these prompts". Before this change, the column a result was stored under
was a running counter, so when a test case skipped a provider the counter fell out of step and
results landed under the wrong column. The change replaces the counter with a lookup: it builds a
map from a key made of the provider's label and the prompt's label to the column number, and looks
each result's column up in that map. It also makes the rate limiter honor a `retry-after` header
only when the response was actually rate limited. Nothing else is meant to change.

## Summary

| Severity | Findings | Action required |
| --- | --- | --- |
| 🔴 High | 1 | Two providers that share a label are written into one results column. Address columns by position, not by label (#1). |
| 🟡 Medium | 0 | |
| 🟢 Low | 2 | A result whose column cannot be found is dropped with only a log line (#2). The whole prompts column of the `evals` row is rewritten once per finished result (#3, pre-existing). |

Merge-blocking, for the same reason as the first review. The SQL confirms the write path the
first review inferred from model calls: two `insert into "eval_results"` statements run on both
revisions, with no conflict clause and no unique index that could reject a second row at the same
column address. The SQL does not show the duplicate address itself, because `prompt_idx` is a
bound value and bound values are not recorded. Finding #1 says exactly what is and is not visible.

## Findings

### 1 · 🔴 HIGH - Two providers that share a label are written into one results column, and the first provider's column comes back empty

**File:** [src/evaluator.ts:1078-1080](src/evaluator.ts) (map built) and [src/evaluator.ts:1316-1321](src/evaluator.ts) (lookup) · **Evidence:** changed trace `runs every provider and stores one result per provider` (test/evaluator.sharedProviderLabel.test.ts), 16 SQL statements on each revision, confirmed by running the scenario on both revisions in the first review

**Background.** `Evaluator._runEvaluation` schedules every provider and prompt combination, runs
it, and hands each result to `Eval.addResult`, which calls `EvalResult.createFromEvaluateResult`
([src/models/evalResult.ts:160](src/models/evalResult.ts)) to insert one row into the
`eval_results` table. Each row carries `prompt_idx`, the number of the results column it belongs
to, and the table's only constraints are non-unique indexes
([src/database/tables.ts:80](src/database/tables.ts)). The web viewer and the CLI table place each
result with `row.outputs[promptIdx]`, so two rows with the same `prompt_idx` in one test row share a
cell and the later one wins.

```
Evaluator._runEvaluation                (recording: two echo providers labeled "chat-model",
 |                                       one prompt labeled "say-word", one test case)
 |  Eval.create  -> BEGIN DEFERRED
 |                  insert into "evals" (...) values (?, ...)
 |                  insert into "prompts" (...) on conflict do nothing
 |                  insert into "evals_to_prompts" (...) on conflict do nothing
 |                  insert into "datasets" (...) on conflict do nothing
 |                  insert into "evals_to_datasets" (...) on conflict do nothing
 |               -> COMMIT
 |  build the columns: generateIdFromPrompt(prompt) -> <v29>, twice (both revisions)
 |  Eval.addPrompts -> update "evals" set "prompts" = ? where "evals"."id" = ?
 |
 |  schedule the runs, one per provider:
 |    HEAD only: generateIdFromPrompt(prompt) -> <v29>        same token as above, twice
 |               promptIdx = promptIndexMap.get("chat-model:<v29>")   not a recorded call
 |    BASE:      promptIdx = running counter                          not a recorded call
 |
 |  for each run: Eval.addResult(result) -> EvalResult.createFromEvaluateResult
 |     -> insert into "eval_results" ("id", ..., "eval_id", "prompt_idx", "test_idx", ...)
 |        values (?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?, ?, ?, ...) returning ...
 |        no "on conflict" clause, no unique index on (eval_id, prompt_idx, test_idx)
 |        BASE: two rows, prompt_idx bound to 0 then 1      <- the values are not recorded
 |        HEAD: two rows, prompt_idx bound to 1 then 1      <- identical statement text
 |     -> update "evals" set "prompts" = ?  (once per finished result, see #3)
 |  Eval.save -> update "evals" set "results" = ?, "config" = ?, "prompts" = ?, "vars" = ?
 v
Eval.loadResults -> select ... "prompt_idx" ... from "eval_results" where "eval_id" = ?
Eval.getTable   -> row.outputs[promptIdx] = result
      BASE: [fast result, smart result]           HEAD: [empty, smart result]
```

**What is right.** When a test-level filter skips the first provider, the head revision stores
the one result under column 1, where it belongs. The new trace `keeps a filtered-out provider
column empty and stores the result under its own column` shows this with one `insert into
"eval_results"` statement, and the base counter would have put it under column 0.

**What is off.** A person who compares two configurations of one model and gives them the same
label, the natural way to set up an A/B comparison, gets a table with the first column empty and
the second column showing only whichever variant finished last, and the SQL shows why nothing
stops it: the insert has no conflict clause and the table has no unique index on the column
address, so the second row at the same address is accepted without an error, a warning, or a
different statement. The recording proves both rows are written on both revisions and that the
statement text is identical, but it cannot show that the two rows carry the same `prompt_idx`,
because that number travels as a bound `?` inside the result object (`<v94>` and `<v128>` on head),
whose tokens differ for other reasons and are never broken down to the field. What the tokens do
show is the prompt half of the lookup key: the two `generateIdFromPrompt` calls the change adds
return `<v29>`, the same token as the calls that built the columns, so both scheduled runs look up
a key with the same prompt id, while the provider half is a label read from an object and never
passes through a recorded call.

**Fix.** Address columns by position rather than by name: while building the `prompts` array,
record the index for each provider and prompt pair by object identity (a `Map<ApiProvider,
Map<Prompt, number>>` or a two-dimensional array indexed by provider position and prompt
position), and look that up in the scheduling loop. Add the test below next to the existing
evaluator tests. It passes on base and fails on head.

```ts
it('keeps one column per provider when two providers share a label', async () => {
  const fast = new EchoProvider({ id: 'echo:fast', label: 'chat-model' })
  const smart = new EchoProvider({ id: 'echo:smart', label: 'chat-model' })
  const testSuite: TestSuite = {
    providers: [fast, smart],
    prompts: [{ raw: 'Say {{ word }}', label: 'say-word' }],
    tests: [{ vars: { word: 'hello' } }],
  }
  const evalRecord = await Eval.create({}, testSuite.prompts, { id: randomUUID() })
  await evaluate(testSuite, evalRecord, { maxConcurrency: 1 })
  const summary = await evalRecord.toEvaluateSummary()
  expect(summary.results.map((r) => r.promptIdx).sort()).toEqual([0, 1])
  const table = await evalRecord.getTable()
  expect(table.body[0].outputs.filter(Boolean)).toHaveLength(2)
})
```

### 🟢 Low

- **2** · A result whose column cannot be found is silently dropped - [src/evaluator.ts:1318-1321](src/evaluator.ts) - when the lookup misses, the code writes a warning and `continue`s, so the person gets fewer results than they configured with no error and no failed row. No trace reaches this branch, and it cannot be reached while the map and the loop build the key the same way, so the evidence is the source diff only. Record it as an error result or throw, so a missing column is visible in the table and the exit code.
- **3** · The prompts column of the `evals` row is rewritten once per finished result - [src/evaluator.ts:1821](src/evaluator.ts) calling [src/models/eval.ts:1132](src/models/eval.ts) - the shared-label trace runs `update "evals" set "prompts" = ? where "evals"."id" = ?` four times for two results (start, once per result, end), and the wildcard trace three times for one result. The statement rewrites the whole prompts JSON, which grows with the number of prompts and carries per-column metrics, so a large evaluation issues thousands of full-row updates. This is the same on both revisions and is not part of the change. Update the column once at the end, or on a timer, and keep the per-result write for the `eval_results` row only.

## Checks performed

| Check | Result | Note |
| --- | --- | --- |
| Recorded behavior compared | ⚠️ 1 changed, 1 new, 0 removed → #1 | run-to-run noise such as timings and generated ids is ignored, so the one changed trace is a real difference in what ran. The two database traces on base and the three on head were re-blessed because the recorder changed, not the code |
| Behavior changed in code the PR did not touch | ✅ none | the only moved calls are the two `generateIdFromPrompt` calls inside `Evaluator._runEvaluation`, which the diff edits. The diagram again marks the end-of-run telemetry block as removed, but both recordings contain it under `_runEvaluation` at the same point (events 478 and 486), an alignment artifact of the inserted calls |
| Places that should have the check but do not | ✅ | no security-labeled or authorization code is involved |
| Tests and recordings for the new behavior | ❌ 1 gap (detail ↓) | the change's own tests mock the prompt id function, so their recordings cannot see the lookup. The shared-label scenario has no test in the repository other than the one written for the first review |
| Database queries | ⚠️ → #1, #3 | 16 statements in the shared-label trace on each revision, identical text, zero SQL diff (no new or removed queries or tables). All statements are prepared with `?` placeholders and explicit column lists, no `select *`, no string building. The `eval_results` insert has no conflict clause and the table has no unique index on (eval_id, prompt_idx, test_idx), so a duplicate column address is accepted (#1). The prompts column rewrite runs once per result (#3) |
| HTTP responses | ✅ clean | no HTTP is served or called in the gold set. The rate limiter change is header handling on an in-memory object, covered below |
| Intended changes confirmed by a recording | ✅ | column lookup for a skipped provider: new trace `keeps a filtered-out provider column empty ...` runs one `insert into "eval_results"`. Retry-after handling: `should update state from rate limit headers` still runs `ProviderRateLimitState.updateFromHeaders` with the same call shape on a successful response |

<details>
<summary><b>Review detail</b> - features, coverage, labels, drift</summary>

### Feature List

1. **Column lookup by key** - `Evaluator._runEvaluation` builds `promptIndexMap` from `${provider label or id}:${prompt id}` to column number and looks each scheduled run's column up in it instead of counting.
2. **Skip on lookup miss** - a scheduled run whose key is not in the map logs a warning and is skipped.
3. **Retry-after only when rate limited** - `ProviderRateLimitState.updateFromHeaders` takes an `isRateLimited` flag and applies `retry-after-ms` only when it is true.

### Coverage Matrix

| Feature | Covered by | Status |
| --- | --- | --- |
| Column lookup by key, providers sharing a label | `runs every provider and stores one result per provider` (changed) | ✅ → #1 |
| Column lookup by key, first provider skipped by a test-level filter | `keeps a filtered-out provider column empty and stores the result under its own column` (new) | ✅ |
| Column lookup by key, second provider skipped by a wildcard filter | `evaluate with test-level providers filter using wildcard` (unchanged) | ✅ |
| **Column lookup by key, as exercised by the change's own tests** | `promptIdx aligns with prompts array when test-level providers filter skips providers` and its prompts-filter twin in test/evaluator.test.ts | ❌ **uncovered** as a recording: that file replaces `generateIdFromPrompt` with a stub, so the added lookup is invisible in it. Close it with the focused tests above, which use the real id function and the built-in echo provider |
| Skip on lookup miss | no test | - (unreachable while both sides build the same key, see #2) |
| Retry-after only when rate limited | `should update state from rate limit headers` for the function (call shape unchanged). The two branches are unit-tested in test/scheduler/providerRateLimitState.test.ts but not recorded | ✅ |

### Suggested Labels

- **`crypto.digest`** - [src/util/createHash.ts:3](src/util/createHash.ts) `sha256` - the hash that turns a label into an id. Labeling it lets the next review see when identity derivation moves into a hot loop, which is exactly what this change did.
- **`prompt.identity`** (project label) - [src/models/prompt.ts:24](src/models/prompt.ts) `generateIdFromPrompt` - the one function that decides when two prompts count as the same prompt. Any change in who calls it is worth a look.

### Behavioral Drift

Intended drift: the shared-label evaluation trace changed by exactly two added calls,
`generateIdFromPrompt` and its `sha256`, inside `Evaluator._runEvaluation`, one per scheduled run.
That is the lookup the change introduces, and the trace is blessed on head with that shape. The SQL
did not move: the 16 statements, their order, and their text are the same on both revisions, so
the compare reports no new or removed queries and no new or removed tables. The difference between
the revisions is entirely in the call shape.

What the SQL shows. The full write path is now visible: `Eval.create` opens `BEGIN DEFERRED`,
inserts the `evals`, `prompts`, `evals_to_prompts`, `datasets` and `evals_to_datasets` rows and
runs `COMMIT`. Each result produces one `insert into "eval_results"` with a `returning` clause and
no conflict clause, followed by an `update "evals" set "prompts"`. The end of the run updates the
`evals` row, reads the results back with one `select ... from "eval_results" where "eval_id" = ?`,
and reads `traces`. There are two `eval_results` inserts on both revisions, so both rows are
written on head as well, and the database is not asked to reject a duplicate column address.

What the SQL does not show. The value written into `prompt_idx` is bound to a `?` and the hook
records the statement text only, so the recording cannot show that head writes 1 and 1 where base
writes 0 and 1. Sanitization is not the limit here, the value never reaches the recording. The
tokens that do exist point in the right direction without closing the case: the two added
`generateIdFromPrompt` calls return `<v29>`, the same token as the column-building calls, so the
prompt half of both lookup keys is equal, but the provider label never passes through a recorded
call and the `promptIdx` field is inside the result object token, which differs between the two
results for other reasons.

Held still: the wildcard filter trace from test/evaluator.test.ts did not move, because that file
stubs `generateIdFromPrompt`, and the rate-limit header trace did not move, because
`updateFromHeaders` gained a parameter but is called from the same place with the same shape.

New: the filtered-first-provider trace, added on head for the branch the change targets. It runs
the same functions and the same statement kinds as the shared-label trace (14 statements, one
`eval_results` insert), and is kept because it drives the skipped-provider branch that the other
does not.

</details>

## Setup notes

**Branches and commits.** `appmap-base-sql` was created from `appmap-base` (tip `d3a1ad1d8`, which
is BASE `3697c4f31` plus the four setup commits of the first review) and carries three new commits:
commands `4baa83147`, test setup `6417047b8`, gold baseline `b213680ea`. `appmap-head-sql` was
created from `appmap-head` (tip `3e1023e91`, HEAD `0f4ae8469` plus the same four commits and the
first review's gold update) and carries the same two setup commits as `5eab402b5` and `d0f5db8d1`,
then the gold update `b6c33abd5`. Nothing was pushed. The repository's pre-commit hook ran Prettier
and Biome on every commit and changed nothing. The recorder is the local appmap-node checkout at
/home/user/work/appmap-node on branch `feat/better-sqlite3-hook` (commit `cde6858`), whose `dist/`
was already built. The checkout was on a different branch when this run started and was switched
to the hook branch so the source matches the build.

**Record command from `plan`** (run from /home/user/work/promptfoo on `appmap-head-sql`):

```
node /home/user/work/appmap-node/bin/appmap-node.js npx vitest test/evaluator.sharedProviderLabel.test.ts test/scheduler/providerRateLimitState.test.ts test/evaluator.test.ts -t '(runs every provider and stores one result per provider|should update state from rate limit headers|evaluate with test-level providers filter using wildcard|keeps a filtered-out provider column empty and stores the result under its own column)' --sequence.shuffle=false
```

The manifest sets `framework: vitest`, `args: --sequence.shuffle=false`, and now
`runner: node /home/user/work/appmap-node/bin/appmap-node.js npx vitest`. The runner path is
machine-specific and is there only for this exercise. On `appmap-base-sql` the command is the same
with three test names, because the fourth test exists only on head.

**Manifest entries and committed baseline sizes (sanitized bytes, events, SQL events).**

| Entry | Test file | Base | Head |
| --- | --- | --- | --- |
| runs every provider and stores one result per provider | test/evaluator.sharedProviderLabel.test.ts | 249,076 (626 events, 16 SQL) | 250,021 (634 events, 16 SQL) |
| should update state from rate limit headers | test/scheduler/providerRateLimitState.test.ts | 17,768 (62 events, 0 SQL) | 17,768 (unchanged) |
| evaluate with test-level providers filter using wildcard | test/evaluator.test.ts | 132,976 (366 events, 13 SQL) | 132,951 (366 events, 13 SQL) |
| keeps a filtered-out provider column empty and stores the result under its own column | test/evaluator.sharedProviderLabel.test.ts | not present | 167,888 (444 events, 14 SQL) |

Against the first run, each database trace grew by exactly two events per SQL statement (a call
and a return): 594 to 626 and 602 to 634 for the shared-label trace, 340 to 366 for the wildcard
trace, 420 to 444 for the filtered trace. The wildcard trace differs by 25 bytes between base and
head because of token numbering, and the compare reports it unchanged.

**Distinct SQL statements seen** (shared-label trace, in order, with counts, long column lists
shortened):

```
1x BEGIN DEFERRED
1x insert into "evals" ("id", "created_at", "author", "description", "results", "config",
     "prompts", "vars", "runtime_options", "is_redteam") values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
1x insert into "prompts" ("id", "created_at", "prompt") values (?, CURRENT_TIMESTAMP, ?)
     on conflict do nothing
1x insert into "evals_to_prompts" ("eval_id", "prompt_id") values (?, ?) on conflict do nothing
1x insert into "datasets" ("id", "tests", "created_at") values (?, ?, CURRENT_TIMESTAMP)
     on conflict do nothing
1x insert into "evals_to_datasets" ("eval_id", "dataset_id") values (?, ?) on conflict do nothing
1x COMMIT
4x update "evals" set "prompts" = ? where "evals"."id" = ?
2x insert into "eval_results" ("id", "created_at", "updated_at", "eval_id", "prompt_idx",
     "test_idx", "test_case", "prompt", "prompt_id", "provider", ... 20 columns)
     values (?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?, ?, ?, ...) returning ... 20 columns
1x update "evals" set "results" = ?, "config" = ?, "prompts" = ?, "vars" = ? where "evals"."id" = ?
1x select ... 20 columns ... from "eval_results" where "eval_results"."eval_id" = ?
1x select "id", "trace_id", "evaluation_id", "test_case_id", "created_at", "metadata"
     from "traces" where "traces"."evaluation_id" = ?
```

The wildcard trace has the same statements with one `eval_results` insert, three prompts updates,
and no `traces` select. The filtered trace has one insert, three prompts updates, and the `traces`
select. No statement threw, so no SQL exception events were recorded. The `BEGIN` and `COMMIT`
come from the `db.transaction()` in `Eval.create` ([src/models/eval.ts:496](src/models/eval.ts)).

**What did not work and how it was handled.**

- The first `check --record` on `appmap-base-sql` with the new runner recorded zero SQL events,
  although the build contains the hook. The cause is how the driver is loaded. appmap-node applies
  its driver hooks inside a proxy on `Module.prototype.require`, so a module is hooked when
  something calls `require()` for it. `src/database/index.ts` says `import Database from
  'better-sqlite3'`, and vitest 4 loads packages from node_modules through a native ESM `import()`,
  which does not pass through `require()`. Three small scripts run against promptfoo's node_modules
  confirmed it: a CommonJS `require('better-sqlite3')` produced 4 SQL events, an ESM `import`
  produced no events at all (appmap-node wrote no recording), and the same ESM script with a
  CommonJS preload that ran after the hook was installed produced 4 SQL events.
- The fix is a twelve-line shim in `vitest.setup.ts`, committed on both branches as "test setup:
  require better-sqlite3 through CommonJS when recording with appmap-node". When `NODE_OPTIONS`
  contains `appmap-node` (appmap-node puts its register script there), the setup file calls
  `createRequire(import.meta.url)('better-sqlite3')` once before any test runs. Node keeps one
  CommonJS module cache, so the later ESM import receives the same, already hooked, `Database`
  class. The shim does nothing in a normal test run. A preload through the manifest's `record_env`
  was considered and rejected, because appmap-node appends its own `--require` after any existing
  `NODE_OPTIONS`, so a preload there would load the driver before the hook exists. vitest 4 has
  no command-line flag for setup files, so the shared setup file was the smallest change.
- The task asked to re-bless all entries. The engine leaves a baseline byte-identical when its
  behavioral digest is unchanged, and the rate-limit trace touches no database, so `update` blessed
  two of three entries on base and three of four on head and left the rate-limit trace as it was.
  The commit messages say the reason for the re-bless is the recorder change.
- The hook records the statement text and no bound parameters, so the `prompt_idx` values are not
  in the recordings. This is the limit that keeps the SQL from showing the collision directly. It is
  a property of the hook, not of sanitization.
- `check --record` on head warned, as in the first run, that the filtered-first-provider entry
  runs nothing the shared-label entry does not (98 percent overlap). It is kept for the branch it
  drives, as its manifest summary says.
- The `check --record` step was stable on both revisions for every entry. `update --dry-run` on
  base reported two blesses and one unchanged, and the compare reported one changed trace and one
  new one, the same shape as the first run.

**This run against the first run.** The first review inferred the database writes from model calls
(`Eval.addResult`, `EvalResult.createFromEvaluateResult`) and from one `DrizzleLogWriter.write`
call per statement whose text was a sanitized token. This run sees the statements themselves and
confirms that inference exactly: two `eval_results` inserts on both revisions, identical text, no
conflict clause, no transaction around them, and a zero SQL diff. The SQL adds two things the
first run could only argue from source: the database is never asked to reject a duplicate column
address, and the prompts column is rewritten once per result. It does not add the one fact that
would prove the bug from the recording alone, the two equal `prompt_idx` values, because bound
values are not captured. The verdict, the finding, the fix and the regression test are unchanged.
The compare result is also unchanged in shape: one changed trace, one new trace, and the same two
added calls, so on this change the SQL capture improves the evidence without moving the diff.

## How the recorder was extended

The hook in `src/hooks/betterSqlite3.ts` applies when a module is required by the id
`better-sqlite3`, and it takes the exported `Database` class. It replaces `Database.prototype.exec`
and `Database.prototype.pragma` with proxies that emit an SQL event with the statement text, or
`PRAGMA <text>` for a pragma, before the call and a return event right after it. It wraps
`Database.prototype.prepare` so that the first statement it returns reveals the `Statement`
prototype, which better-sqlite3 does not export, and patches `run`, `get`, `all` and `iterate` on
it once. Each patched method reads the statement's `source` property for the SQL text, so
statements inside a `transaction()`, including the `BEGIN` and `COMMIT` better-sqlite3 prepares
itself, are recorded like any other. A method that throws is recorded as an exception event and the
error is rethrown. `iterate` hands rows out lazily, so its return event is emitted when the
iterator is exhausted, returned early, or throws, through a plain iterator object that forwards to
the native one.

Copyright 2026 Elizabeth Lawler. CC BY 4.0.
