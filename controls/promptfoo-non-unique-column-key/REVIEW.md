# AppMap Behavioral Review - results column lookup by provider label and prompt id (promptfoo #7544)

**Revisions:** `appmap-head` (0f4ae8469) vs `appmap-base` (3697c4f31) · **Date:** 2026-09-16 ·
**Commits:** `0f4ae8469` fix(eval): correct promptIdx alignment with test-level filtering (#7544) (plus, on both branches, the recording setup and gold-trace commits listed under Setup notes)

> ⚠️ **How this review works.** Gold traces are recorded test runs that show which functions each
> test actually executes. Sixteen such recordings are committed on the base revision. The same
> tests were re-run on the head revision, two more were added there, and the recordings were
> compared ignoring timings and captured values, so every reported change is a real difference in
> what ran. Two caveats apply to everything below. First, this is the first baseline for the
> repository, seeded for this exercise on the parent commit. Second, the recorder cannot hook the
> `better-sqlite3` driver promptfoo uses under vitest's module loading, so database writes appear
> as calls into the `Eval` and `EvalResult` models and one `DrizzleLogWriter.write` call per
> statement, not as SQL query events.

## What the change does

promptfoo runs each prompt against each configured AI provider and shows the results as a table
with one column per provider and prompt pair. A test case can say "only run me on these
providers" or "only with these prompts". Before this change, the column a result was stored under
was a running counter, so when a test case skipped a provider the counter fell out of step and
results landed under the wrong column. The change replaces the counter with a lookup: it builds a
map from a key made of the provider's label and the prompt's id to the column number, and looks
each result's column up in that map. It also makes the rate limiter honor a `retry-after` header
only when the response was actually rate limited, so a proxy that adds the header to a successful
response no longer pauses the queue. Nothing else is meant to change.

## Summary

| Severity | Findings | Action required |
| --- | --- | --- |
| 🔴 High | 1 | Two providers that share a label, or two prompts that share a label, are written into one results column. Address columns by position, not by label (#1). |
| 🟡 Medium | 0 | |
| 🟢 Low | 1 | A result whose column cannot be found is dropped with only a log line (#2). |

Merge-blocking. The fix for skipped providers is correct, but the key it uses to find a column is
not unique, so the pull request trades a misaligned column for a missing one. Finding #1 has the
fix and two regression tests, already in the repository, that pass on base and fail on head.

## Findings

### 1 · 🔴 HIGH - Two providers that share a label are written into one results column, and the first provider's column comes back empty

**File:** [src/evaluator.ts:1075-1082](src/evaluator.ts) (map built) and [src/evaluator.ts:1313-1321](src/evaluator.ts) (lookup) · **Evidence:** changed trace `runs both providers that share a label and reads both results back through the table` (test/evaluator.columns.test.ts), and the two regression tests in the same file, which fail on head with `[1, 1]` where base gives `[0, 1]`

**Background.** `Evaluator._runEvaluation` is the function that schedules every provider and
prompt combination, runs it, and hands the result to `Eval.addResult`, which inserts a row into the
`eval_results` table. Each row carries `promptIdx`, the number of the results column it belongs to.
`Eval.getTable` and the web view place each result with `row.outputs[promptIdx]`, so two results
with the same `promptIdx` in the same row occupy one cell and the later one wins.

```
Evaluator._runEvaluation                     (recording: two echo providers, both labeled
 |                                            "chat-model", one prompt labeled "say-word")
 |  build the columns
 |    for provider in [fast, smart], prompt in [say-word]:
 |      providerKey = provider.label || provider.id()   -> "chat-model"  (both)
 |      promptId    = generateIdFromPrompt(prompt)      -> sha256("say-word")  (both)
 |    columns = [0: chat-model/say-word, 1: chat-model/say-word]
 |    HEAD only: promptIndexMap.set("chat-model:<sha>", 0)
 |               promptIndexMap.set("chat-model:<sha>", 1)   <- same key, one entry survives
 |
 |  schedule the runs
 |    for provider, prompt:
 |      HEAD only: generateIdFromPrompt(prompt) -> sha256    <- the added calls in the trace,
 |                                                              one per provider, equal tokens
 |                 promptIdx = promptIndexMap.get("chat-model:<sha>")  -> 1 for fast, 1 for smart
 |      BASE:      promptIdx = running counter                         -> 0 for fast, 1 for smart
 |
 |  processEvalStep -> Eval.addResult -> EvalResult.createFromEvaluateResult -> insert eval_results
 |      two rows on both revisions, but on HEAD both rows say prompt_idx = 1
 v
Eval.getTable -> convertResultsToTable: row.outputs[promptIdx] = result
      BASE: [fast result, smart result]           HEAD: [empty, smart result]
```

**What is right.** When a test-level filter skips the first provider, the head revision stores the
one result under column 1, where it belongs. The new trace `stores the result under the second
column when a test-level filter skips the first provider` shows this, and the same test fails on
base, where the counter puts it under column 0.

**What is off.** A person who compares two configurations of one model and gives them the same
label, the natural way to set up an A/B comparison, gets a table with the first column empty and
the second column showing only whichever variant finished last. The same happens to two prompts
that share a label, because a prompt's id is the hash of its label. Two evaluations ran and two
rows were written, so nothing fails and no warning is printed. The recording shows it as eight
added events, two `generateIdFromPrompt` calls each calling `sha256`, inside the scheduling loop,
and the two hashes come back as the same sanitized token, which is the recording's way of saying
the two providers derived the same key. The key `${providerKey}:${promptId}` is built from a
display label and a label hash, and neither is unique: the project's own test `evaluate with
multiple providers` passes the same provider twice. The same key already existed on base for a
different job, matching a previous run's metrics on resume, where a collision only merges
statistics. Reusing it to address a column requires uniqueness the key never had.

**Fix.** Address columns by position rather than by name: while building the `prompts` array,
record the index for each provider and prompt pair by object identity (a `Map<ApiProvider,
Map<Prompt, number>>` or a two-dimensional array indexed by provider position and prompt
position), and look that up in the scheduling loop. Keep the two regression tests already in
test/evaluator.columns.test.ts, which pass on base and fail on head:

```ts
it('stores one result per provider under its own column when two providers share a label', async () => {
  const fast = new EchoProvider({ id: 'echo:fast', label: 'chat-model', config: { variant: 'fast' } });
  const smart = new EchoProvider({ id: 'echo:smart', label: 'chat-model', config: { variant: 'smart' } });
  const { summary, table } = await run({
    providers: [fast, smart],
    prompts: [{ raw: 'Say {{ word }}', label: 'say-word' }],
    tests: [{ vars: { word: 'hello' } }],
  });
  expect(summary.results.map((r) => r.promptIdx).sort()).toEqual([0, 1]);
  expect(table.body[0].outputs.filter(Boolean)).toHaveLength(2);
});
```

The prompt-side twin, two prompts labeled `same-label` on one provider, is the third test in the
same file and fails the same way.

### 🟢 Low

- **2** · A result whose column cannot be found is silently dropped - [src/evaluator.ts:1318-1321](src/evaluator.ts) - when the lookup misses, the code writes a warning and `continue`s, so the person gets fewer results than they configured with no error and no failed row. No trace reaches this branch, and it cannot be reached while the map and the loop build the key the same way, so the evidence is the source diff only. Record it as an error result or throw, so a missing column is visible in the table and the exit code.

## Checks performed

| Check | Result | Note |
| --- | --- | --- |
| Recorded behavior compared | ⚠️ 1 changed, 2 new, 0 removed → #1 | run-to-run noise such as timings and generated ids is ignored, so the one changed trace is a real difference in what ran. The fifteen traces of the stage 2 baseline did not change at all |
| Behavior changed in code the PR did not touch | ✅ none | the only added calls are inside `Evaluator._runEvaluation`, which the diff edits. The diagram diff also marks the end-of-run telemetry block as removed, but both recordings contain it once at the same point, an alignment artifact of the eight inserted events |
| Places that should have the check but do not | ✅ | no security-labeled or authorization code is involved |
| Tests and recordings for the new behavior | ❌ 1 gap (detail ↓) | the change's own tests, and every test in test/evaluator.test.ts, stub `generateIdFromPrompt`, so their recordings cannot see the lookup. The shared-label scenario had no assertion on columns until this review added test/evaluator.columns.test.ts |
| Database queries | ✅ clean | the same model calls and the same number of `DrizzleLogWriter.write` statements (14) run on both revisions in the changed trace. The SQL text and the column value are not captured for this driver, so the collision itself is not visible in the recording |
| HTTP responses | ✅ clean | none of the seven HTTP traces changed. The rate limiter change is header handling on an in-memory object, covered below |
| Intended changes confirmed by a recording | ✅ | column lookup for a skipped provider: new trace `stores the result under the second column ...` puts the result under column 1 and the same test fails on base. Retry-after only when rate limited: new trace `should not call markRateLimited for successful responses with retry-after headers` runs `updateFromHeaders` and `SlotQueue.updateRateLimitState` and never `markRateLimited`, while the baseline `should update state from rate limit headers` kept the same call shape |

<details>
<summary><b>Review detail</b> - features, coverage, labels, drift</summary>

### Feature List

1. **Column lookup by key** - `Evaluator._runEvaluation` builds `promptIndexMap` from `${provider label or id}:${prompt id}` to column number and looks each scheduled run's column up in it instead of counting.
2. **Skip on lookup miss** - a scheduled run whose key is not in the map logs a warning and is skipped.
3. **Retry-after only when rate limited** - `ProviderRateLimitState.updateFromHeaders` takes an `isRateLimited` flag and applies `retry-after-ms` only when it is true.

### Coverage Matrix

| Feature | Covered by | Status |
| --- | --- | --- |
| Column lookup by key, providers sharing a label, real id function | `runs both providers that share a label and reads both results back through the table` (changed, both branches) | ✅ → #1 |
| Column lookup by key, prompts sharing a label | regression test `stores one result per prompt under its own column when two prompts share a label` (fails on head, so not a gold entry) | ✅ → #1 |
| Column lookup by key, first provider skipped by a test-level filter | `stores the result under the second column when a test-level filter skips the first provider` (new, head only) | ✅ |
| Column lookup by key, second provider skipped by a wildcard filter | `evaluate with test-level providers filter using wildcard` (unchanged) | ✅ |
| **Column lookup by key, as exercised by the project's evaluator tests** | `evaluate with multiple providers`, `evaluate with allowed prompts filtering`, `evaluate with provider error response`, and the change's own `promptIdx aligns with prompts array ...` pair in test/evaluator.test.ts | ❌ **blind as recordings**: that file replaces `generateIdFromPrompt` with a stub for every test, so the added lookup is invisible in all of them and the compare reported them unchanged. `evaluate with multiple providers` even passes the same provider twice and asserts nothing about columns. Closed by test/evaluator.columns.test.ts, which uses the real id function |
| Skip on lookup miss | no test | - (unreachable while both sides build the same key, see #2) |
| Retry-after only when rate limited | `should not call markRateLimited for successful responses with retry-after headers` (new, head only, from the change's own tests) for the refused branch. `should update state from rate limit headers` (unchanged) for the function's call shape. The accepting branch, `should call markRateLimited for rate-limited responses with retry-after headers`, is unit-tested on head and not recorded | ✅ |

### Suggested Labels

- **`prompt.identity`** (project label) - [src/models/prompt.ts:24](src/models/prompt.ts) `generateIdFromPrompt` - the one function that decides when two prompts count as the same prompt. Its callee `sha256` already carries `crypto.digest`, which is what surfaced the two added calls. Labeling the caller lets the next review name the decision rather than the hash.
- **`eval.column`** (project label) - [src/evaluator.ts:1075](src/evaluator.ts), whatever function ends up owning the column assignment after the fix - the place where a result's column is decided is worth a name, so a later change to it is read as a table-layout change and not as a loop edit.

### Behavioral Drift

Intended drift: the shared-label evaluation trace changed by exactly eight added events,
`generateIdFromPrompt` and its `sha256` inside `Evaluator._runEvaluation`, one pair per scheduled
run, and the two hashes are the same sanitized token. That is the lookup the change introduces,
and the trace is blessed on head with that shape. The diagram diff additionally marks the
end-of-run telemetry block (`Telemetry.record`, `sendEvent`, `fetchWithProxy`) as removed, but
both recordings contain that block once under `_runEvaluation` at the same point, so this is the
diagram realigning after the inserts and not a behavior change.

Held still: all fifteen traces of the stage 2 baseline. The four evaluator traces from
test/evaluator.test.ts did not move because that file stubs `generateIdFromPrompt`. The rate-limit
header trace did not move because `updateFromHeaders` gained a parameter but is called from the
same place with the same shape on a successful response. The storage, server and scheduler traces
are outside the diff.

New: the filtered-first-provider column trace and the retry-after refusal trace, added on head
for the two behaviors the change was written for.

</details>

## Setup notes

**Commits made.** On `appmap-base` (from 3697c4f31): config `7cb024102`, exclusions `cfcf43cc0`,
labels `66dd6af7d`, commands `fafa9ccf5`, recording determinism `377b53547`, gold baseline
`1e83cde23`, gold update `b00d5342f`. On `appmap-head` (from 0f4ae8469) the first six were
cherry-picked as `d176ac201`, `3a1957d7b`, `ebcefb269`, `1be61f7de`, `d47319f18`, `af341f7ce`, and
the gold update is `9a433ebce`. Nothing was pushed. The repository's pre-commit hook ran Prettier
and Biome on every commit and reformatted the manifest once.

**Record command from `plan`** (run from the repository root, HEAD manifest):

```
GOLD_TRACE_FIXED_PORT=43117 npx appmap-node npx vitest run test/evaluator.test.ts test/models/eval.test.ts test/server/routes/eval.filteredMetrics.test.ts test/server/eval.test.ts test/server/routes/providers.test.ts test/server/routes/media.test.ts test/server/routes/user.test.ts test/scheduler/providerRateLimitState.test.ts test/evaluator.columns.test.ts -t '(<the eighteen test names>)' --sequence.shuffle=false --no-file-parallelism
```

The manifest sets `framework: vitest`, `args: --sequence.shuffle=false --no-file-parallelism`
and `record_env: GOLD_TRACE_FIXED_PORT`. The runner is the engine's detected default,
`npx appmap-node npx vitest run`. appmap-node 2.26.3 is used through `npx` and is not a project
dependency.

**Manifest entries and committed baseline sizes (sanitized bytes, events).**

| Entry | Test file | Base | Head |
| --- | --- | --- | --- |
| evaluate with multiple providers | test/evaluator.test.ts | 181,211 (470) | unchanged |
| evaluate with test-level providers filter using wildcard | test/evaluator.test.ts | 123,319 (330) | unchanged |
| evaluate with allowed prompts filtering | test/evaluator.test.ts | 192,315 (498) | unchanged |
| evaluate with provider error response | test/evaluator.test.ts | 105,712 (292) | unchanged |
| should delete an evaluation | test/models/eval.test.ts | 54,956 (168) | unchanged |
| should use parameterized queries for filter values | test/models/eval.test.ts | 4,070 (16) | unchanged |
| should NOT include filteredMetrics when NO filters are active | test/server/routes/eval.filteredMetrics.test.ts | 258,793 (544) | unchanged |
| Passing test and the user changed it to failing | test/server/eval.test.ts | 89,048 (250) | unchanged |
| should return 404 for non-existent eval | test/server/eval.test.ts | 5,042 (16) | unchanged |
| should return 400 for missing providerOptions | test/server/routes/providers.test.ts | 3,607 (10) | unchanged |
| refuses a media key that is not an allowed type and hash-named file | test/server/routes/media.test.ts | 4,151 (12) | unchanged |
| returns 404 for a well-formed key that does not exist | test/server/routes/media.test.ts | 8,410 (28) | unchanged |
| refuses a login request without an API key | test/server/routes/user.test.ts | 3,500 (10) | unchanged |
| refuses an API key the cloud service rejects | test/server/routes/user.test.ts | 4,405 (12) | unchanged |
| should update state from rate limit headers | test/scheduler/providerRateLimitState.test.ts | 17,768 (62) | unchanged |
| runs both providers that share a label and reads both results back through the table | test/evaluator.columns.test.ts | 234,466 (578) | 235,396 (586) |
| stores the result under the second column when a test-level filter skips the first provider | test/evaluator.columns.test.ts | not present | 157,639 (408) |
| should not call markRateLimited for successful responses with retry-after headers | test/scheduler/providerRateLimitState.test.ts | not present | 30,670 (116) |

**What did not work and how it was handled.**

- No SQL events. appmap-node hooks a database driver when it is loaded with `require`. vitest
  loads dependencies with a native ESM import, so no `module:` or `node_modules` `path:` entry in
  appmap.yml records anything: five configurations were tried and each produced the same 74-event
  recording of the same unit test. Database activity is read from the model calls (`Eval.addResult`,
  `EvalResult.createFromEvaluateResult`, `Eval.addPrompts`) and from `DrizzleLogWriter.write`,
  called once per statement with the statement text as its parameter, tokenized by sanitization.
  The column value bound into the insert is therefore not visible in any recording.
- Source labels were stripped. `// @label` comments above functions, the form the config skill
  documents for Node, produced no labels in any recording, because vite removes ordinary comments
  before appmap-node parses the transformed code. Labels are set in appmap.yml under `functions:`
  by function name, which appmap-node applies to a `path:` package. `DrizzleLogWriter.write` was
  left unlabeled because `write` is not a unique function name in `src/`.
- Parallel forks broke recording. The first `check --record` failed in its second run with
  `ENOENT ... tmp/appmap/process/<timestamp>.appmap.json.part` from appmap-node's
  `Recording.abandon`: two vitest forks, each with its own appmap-node, raced for the same
  process-recording file. `--no-file-parallelism` in the manifest args fixed it.
- Every HTTP trace was nondeterministic. The second `check --record` reported eight unstable
  traces, all of them server tests, and the only difference between the two runs of each was the
  port in supertest's own request (`external-service:127.0.0.1:<port>`). A shim in
  `vitest.setup.ts`, active only when the manifest's `record_env` sets `GOLD_TRACE_FIXED_PORT`,
  makes a server asked for port 0 listen on that port. The third check was stable.
- The sequence-diagram diff marks the telemetry block as removed although it is present in both
  recordings at the same position. It was checked by walking the raw events of both baselines:
  the head baseline has exactly eight more events, all of them the added hash calls.
- Sanitization keeps object property names. Two fixture labels from the column tests appear in
  the shared-label baselines as property names of a conversations map and a rate-limit metrics
  map. They are test fixtures.
- Two known limits of the CLI compare were watched for. It counts only recordings whose
  `metadata.recorder.type` is `tests` as changed. Every recording here is a vitest test recording
  with that type, so the one changed trace was counted. Its digest drops root events outside an
  HTTP request when a trace also contains one, so for the seven server traces a change in
  `createApp` or in the test's own setup would not register. None of those traces was expected to
  change and none did, so the limit was not exercised.
- `check` warns that `evaluate with provider error response` runs no function the multi-provider
  entry does not. It is kept for the error branch and the manifest says so.

**Deviation.** Node is 22.23.2 while `.nvmrc` says 24, which the `engines` field allows. The AppMap
CLI is 3.201.3 at `~/.appmap/bin/appmap`. The database is the in-memory SQLite the project's own
tests use, opened by the same better-sqlite3 driver as production, so no container was needed.

Copyright 2026 Elizabeth Lawler. CC BY 4.0.
