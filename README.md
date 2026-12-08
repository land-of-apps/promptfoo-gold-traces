# promptfoo gold trace examples

<!-- cover:start -->
## The issues in this repository

Each issue has its own folder with its own README and `reproduce.sh`. Pick one, open its folder, and follow "Reproduce it". The pictures are drawn from the recordings in that folder.

### [promptfoo: Results that quietly vanished from the table](controls/promptfoo-non-unique-column-key/)

promptfoo tests prompts against several AI models and shows the answers in a table, one column per model and prompt. PR 7544 fixed a real column-numbering bug, but it looks up each result's column by a key built from the model's label and the prompt's id, and neither is unique. When two models share a label, both results land in the same column and one silently disappears from the table. Shipped 8 Feb 2026, fixed 25 Jul 2026 (PR 10208). **Data integrity, SQL.** Control case: HEAD introduced the defect.

[![What goes wrong](controls/promptfoo-non-unique-column-key/diagrams/issue-flow.svg)](controls/promptfoo-non-unique-column-key/)

<details><summary>Show the before and after traces</summary>

**Before** (BASE `3697c4f31`): each run's column comes from a running counter; the two results are stored in columns 0 and 1.

![sequence-base](controls/promptfoo-non-unique-column-key/diagrams/sequence-base.png)

**After** (HEAD `0f4ae8469`): the column is looked up by label + prompt id; both providers share the key, so both results are stored in column 1.

![sequence-head](controls/promptfoo-non-unique-column-key/diagrams/sequence-head.png)

</details>

Reproduce: [controls/promptfoo-non-unique-column-key/](controls/promptfoo-non-unique-column-key/) (see its README).

### [promptfoo: The same change, recorded again with SQL captured](controls/promptfoo-non-unique-column-key-with-sql/)

The same promptfoo change as the case beside it, recorded again with the database statements captured, so the column each result is written to (`prompt_idx` in `eval_results`) shows in the recording. When two models share a label, both results are written under the same column and one disappears from the table. **Data integrity, SQL.** Control case: HEAD introduced the defect.

[![What goes wrong](controls/promptfoo-non-unique-column-key-with-sql/diagrams/issue-flow.svg)](controls/promptfoo-non-unique-column-key-with-sql/)

<details><summary>Show the before and after traces</summary>

**Before** (BASE `3697c4f31`): each result is inserted into `eval_results` under its own column.

![sequence-base](controls/promptfoo-non-unique-column-key-with-sql/diagrams/sequence-base.png)

**After** (HEAD `0f4ae8469`): the same inserts, but results whose providers share a label are given the same `prompt_idx`.

![sequence-head](controls/promptfoo-non-unique-column-key-with-sql/diagrams/sequence-head.png)

</details>

Reproduce: [controls/promptfoo-non-unique-column-key-with-sql/](controls/promptfoo-non-unique-column-key-with-sql/) (see its README).
<!-- cover:end -->

AppMap gold trace review cases for promptfoo: each case folder holds the setup files Devin wrote (appmap.yml, the gold trace manifest, focused tests, setup scripts), the recordings, the review, and a `reproduce.sh` that rebuilds it.

How every case is built is in [PROTOCOL.md](PROTOCOL.md). Folder layout is the same as the original `evlawler/goldtrace-examples` repository, so relative paths in the scripts still work.

## Cases

- [`controls/promptfoo-non-unique-column-key`](controls/promptfoo-non-unique-column-key) — from `main`
- [`controls/promptfoo-non-unique-column-key-with-sql`](controls/promptfoo-non-unique-column-key-with-sql) — from `main`

Copied from `evlawler/goldtrace-examples` on 2026-11-23. That repository is unchanged and still holds the full history and Devin's original branches.
