# promptfoo: The same change, recorded again with SQL captured

<!-- cover:start -->
## At a glance

The same promptfoo change as the case beside it, recorded again with the database statements captured, so the column each result is written to (`prompt_idx` in `eval_results`) shows in the recording. When two models share a label, both results are written under the same column and one disappears from the table. **Data integrity, SQL.** Control case: HEAD introduced the defect.

![What goes wrong](diagrams/issue-flow.svg)

## What the recordings show

Every call, query and exception below is from the AppMap recordings committed in this folder. The boxes quote the source line behind each step. Drawn with the `appmap-diagram` skill from getappmap/skills; the notes behind them are in [`diagrams/`](diagrams/), so they can be drawn again.

**Before** (BASE `3697c4f31`): each result is inserted into `eval_results` under its own column.

![sequence-base](diagrams/sequence-base.png)

**After** (HEAD `0f4ae8469`): the same inserts, but results whose providers share a label are given the same `prompt_idx`.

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
    stack          TypeScript, Node, SQLite
    BASE           3697c4f31   the commit before the bug
    HEAD           0f4ae8469   the commit that introduced it
    bug shipped    8 Feb 2026
    bug fixed      25 Jul 2026
    in production  About five and a half months
    taxonomy       lp1-015, unnamed in the taxonomy

The review of HEAD against BASE is in [REVIEW.md](REVIEW.md). It is written as the
review the pull request would have received before merge.

## What the application does

promptfoo runs the same prompts against several AI model configurations and lays the answers out in a table, one column per model, one row per test. People use it to compare models and to catch regressions when a prompt changes.

## What the change did

A change reorganised how results are placed into the table. Each result finds its column by looking up a key made of two labels joined together: the model's label and the prompt's label.

## What it did not see

Neither label is unique. The same model configured two different ways can carry the same label, and two prompts can be given the same name. When two results share a key they land in the same column, and the second overwrites the first. Nothing errors. The table simply has fewer results than there were tests.

## What broke for people

People comparing two configurations of the same model saw one column instead of two, with results silently missing. In a tool whose whole purpose is comparison, a missing column is the worst kind of failure because it looks like a complete answer.

## What a recording shows

    evaluate()    2 echo providers labelled 'chat-model', 1 prompt, 1 test case
    BEGIN DEFERRED
    insert into evals / prompts / evals_to_prompts / datasets
    COMMIT
    generateIdFromPrompt → sha256    HEAD only, once per provider: the new lookup
    insert into eval_results (…, prompt_idx, …) values (?, …)    row 1
    insert into eval_results (…, prompt_idx, …) values (?, …)    row 2, no ON CONFLICT, no unique index
    update evals set prompts = ?    once per finished result
    select … from eval_results where eval_id = ?

## What the review would have said

The number of results written should equal the number of tests run. A recording shows eight responses going in and four rows coming out, with two different configurations resolving to one key. That imbalance is a simple check, and the review would have asked what guaranteed the key was unique. Nothing did.

## How AppMap was instrumented with the skill

- Same repository, same two commits, same four gold tests as the first entry.
- The recorder is a local build of appmap-node with the new better-sqlite3 hook, run through the manifest's runner setting. The hook is in a draft pull request on getappmap/appmap-node.
- The hook alone recorded no SQL at first. appmap-node hooks a driver when it is loaded with require. promptfoo loads better-sqlite3 with an ESM import, and vitest 4 loads it through native import, which never passes through require.
- The workaround is a twelve line shim in vitest.setup.ts. When the recorder is active it requires better-sqlite3 once through CommonJS. Node shares one module cache, so the later import receives the hooked class. The shim does nothing when the recorder is not active.
- Every Drizzle statement then appears as an SQL event with its statement text. Bound values appear as question marks. The hook does not record the values.
- Trace sizes grew by exactly two events per SQL statement. Sixteen statements in the shared label test, thirteen in the wildcard test, fourteen in the filtered test. The rate limit test has no SQL and its baseline did not change.

## Tests added on the version with the bug

- No new tests. The same shared label test and filtered provider test from the first entry.
- One setup change on both branches: the shim in vitest.setup.ts, committed as its own change so it can be reverted when the hook ships and ESM loading is handled in the recorder.

## Was that enough to capture the behavior

- Partly, the same as the first entry, with one more fact.
- The SQL confirms what the first entry inferred from model calls. Two insert statements into eval_results run on both revisions. The statement text and order are identical on BASE and HEAD. The SQL diff is empty.
- The SQL adds one fact the source did not make obvious. The insert has no conflict clause and the table has no unique index over the evaluation, the column and the test row. The inserts run outside the transaction. So a second row at the same column address is accepted without a murmur.
- The SQL still cannot show the collision itself. The column number is bound as a question mark and the hook records statement text only. Recording bound values would show HEAD writing 1 and 1 where BASE writes 0 and 1. That is a recorder feature, not a test gap.
- One new low finding came from the SQL: the whole prompts JSON column of the evaluation row is rewritten once per finished result, on both revisions.

## What the review step said

- Merge blocking, same verdict as the first entry.
- Two providers with the same label land in one column and nothing rejects the second row. The recordings now show the writes, the missing conflict clause and the missing unique index.
- Address columns by position. Consider a unique index over evaluation, column and test row so a collision fails loudly instead of silently.


## What is in this folder

    REVIEW.md          the AppMap behavioral review, findings first, with setup notes at the end
    files/base/        every file the setup added on top of BASE: appmap.yml, the gold
                       traces manifest and baselines, the focused tests
    files/head/        the same on top of HEAD, with the baselines re-recorded there
    reproduce.sh       rebuilds both branches in ./repo and runs the comparison

Nothing here is sent to the upstream project. The files only add recording
configuration and gold traces on top of two of its existing commits, in a local clone.

## Reproduce the review

Needs git, Node, the AppMap CLI at `~/.appmap/bin/appmap` (3.201 or newer, the IDE
extensions install it there) or `appmap` on PATH, and the skills from
getappmap/skills (the script clones them next to this folder if absent).

    ./reproduce.sh              rebuild the branches and compare the committed gold traces
    RECORD=1 ./reproduce.sh     also install, re-record every gold trace on both branches,
                                bless, and then compare

Re-recording needs: Node 22 or newer and npm, plus a build of appmap-node with the better-sqlite3 hook. reproduce.sh clones getappmap/appmap-node at branch feat/better-sqlite3-hook into ../appmap-node next to repo/ and builds it, and the manifest runner points at that build.

To change what is recorded, edit `files/head/appmap.yml`
(and the same file under `files/base/`), or the manifest under `gold_traces`, and run
the script again with `RECORD=1`. The engine's commands are documented in
`skills/appmap-gold-traces/SKILL.md`.

## The commits the setup made

On `appmap-base`:

    76f191637 chore(appmap): add recording config
    e80fa8e41 chore(appmap): exclude noisy leaf helpers from recordings
    f19667713 chore(appmap): add gold-traces manifest with the vitest record commands
    d3a1ad1d8 chore(gold-traces): establish baseline
    4baa83147 commands: record with the local appmap-node build that hooks better-sqlite3
    6417047b8 test setup: require better-sqlite3 through CommonJS when recording with appmap-node
    b213680ea gold baseline: re-record with SQL events

On `appmap-head`, the setup commits cherry-picked, then:

    0add62e0c chore(appmap): add recording config
    ae0cfb579 chore(appmap): exclude noisy leaf helpers from recordings
    e554d8f68 chore(appmap): add gold-traces manifest with the vitest record commands
    8bf6fa01d chore(gold-traces): establish baseline
    3e1023e91 chore(gold-traces): update baseline for promptIdx lookup change
    5eab402b5 commands: record with the local appmap-node build that hooks better-sqlite3
    d0f5db8d1 test setup: require better-sqlite3 through CommonJS when recording with appmap-node
    b6c33abd5 gold update: re-record with SQL events

Repositories, commits and pull request numbers are named. The people who wrote
them are not.

Copyright 2026 Elizabeth Lawler. CC BY 4.0.
