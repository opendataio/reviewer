# PR workflow policy

Projects can choose when an author PR leaves Draft and whether Reviewer's verified fix should request a new review. The worker runs the policy in automatic author mode. The administrator configures it through Projects and shows the worker's recorded state.

## Configuration

The defaults live in `pr-policies.json`. The instance can override them in `repositoryPolicies.<owner/repo>.authorFollowup`. Saved repository settings take precedence and travel with the project in configuration export and import. Existing projects inherit defaults for missing fields.

| Field | Values |
| --- | --- |
| `selfReview` | `automatic` (default in automatic author mode) or `off` |
| `draft` | `readyAfterFix` (default) or `keepDraft` |
| `reviewRequest` | `addressedReviewers` (default) or `off` |
| `protectedTitlePattern` | Case-insensitive regular expression, with `do not merge` and `ci only` in the default |

## Author workflow

In automatic author mode, a writable own PR is privately reviewed once per head, including Draft PRs. The result lives in the bounded self-review history. A finding must point to a visible diff line before it can feed the existing repair pipeline. Private findings never become GitHub comments or review replies. Repairs use local validation, push limits, and exact-head checks, and a new head needs a fresh private review. An incomplete diff or inconclusive assessment cannot authorize a handoff.

A clean private review can move a Draft to Ready under the repository's Draft policy so draft-gated CI can run. The existing repository label plan drives additional CI, including the full-build label when the changed paths require it. My PRs shows **Waiting for reviewer** only after the current non-Draft head passes private review, required CI, and any scheduled full build, with no remaining watched failures, pending checks, conflicts, or actionable feedback. A new head, CI result, or base change invalidates the earlier handoff evidence. GitHub may notify code owners when a Draft becomes Ready.

When a worker recognizes the macOS/Linux `io-uring` mismatch, it offers the exact candidate tree to a Linux test server over SSH. The worker uses aliases configured in `runtime.authorLinuxHosts` or explicitly designated with the `reviewer-linux-` prefix in its own SSH config. It tries at most five known aliases with non-interactive, verified host keys and no forwarding. Targets must provide Git, Cargo, pre-commit, Python, and the project's test dependencies. The candidate runs in a temporary directory and the worker retains only bounded results. A test that runs and fails blocks the candidate. When no target is available, the worker can push a bounded patch through the normal author guards and record GitHub CI as its pending validation. The handoff requires successful code validation evidence on that head.

The worker keeps repairing and validating actionable feedback on Draft PRs. It records a handoff for the precise commit after it pushes a verified feedback or CI fix through the automated author workflow. A rebase by itself leaves the Draft state alone. A renewed review request waits for the current required CI to pass or GitHub to confirm there are no required checks. When private self-review is enabled, that request also waits for private review and configured CI coverage.

Before publishing a state change or a review request, the worker checks authorization, the current head, ownership, conflicts and fresh feedback. It uses GitHub's review request action for reviewers whose feedback the patch addressed. Existing requests and reviews submitted after the fix suppress duplicate notifications. The durable handoff is stored on the existing PR row. Pauses and policy changes are respected on retry. A new head invalidates an older handoff.

The policy chooses behavior. The worker owns exact-head checks, candidate validation, safe push and permission checks. Review intake, CI classification and other PR workflows have their own existing policies and can adopt this approach independently.

My PRs history distinguishes merged PRs from PRs closed without merging. Terminal rows show the last GitHub head and activity date. Previous maintenance blockers and actions stay out of the terminal view. The worker checks up to 15 historical records without a confirmed terminal result per author scan.

## Review queue and automatic follow-up

The tracked list includes PRs admitted into the review queue. The Automatic follow-up filter shows PRs that pass the worker's maintenance and request admission rules, including eligible PRs waiting for CI or an author response. It excludes individually paused PRs and requests held for manual review. The Automatic review queue lists scheduled jobs. Global pause controls execution while preserving eligibility.

The worker checks the diff-size limit at automatic admission. Once recorded, admission survives new heads, base updates and size-limit changes while the PR remains tracked. Existing automated review drafts or history can carry admission forward. Oversized requests stay tracked and a later sync admits them if the diff shrinks and the other rules allow it. Review now can start the selected PR regardless of diff size or global automatic-review pause, without admitting an oversized PR to automatic follow-up. Current-head and incomplete-diff publication checks still apply. The worker sends full file patches within the total workspace review diff budget (320 KiB by default). If GitHub supplies an incomplete patch or the complete diff exceeds the budget, the request stays pending with a visible reason and bounded retry backoff. Older unposted quiet reviews based on incomplete diffs are eligible for reassessment.

When a tracked request needs manual review, the API reports a reason from the same initiating request and quota policy used for admission. A GitHub comment or PR description that mentions the connected reviewer first follows the single-recipient rule. Ordinary senders use the daily automatic review quota and require manual review once it is exhausted. When an ordinary sender mentions the reviewer later in a group, the request remains available for optional manual review, as does an ordinary Slack request. VIP requests qualify for automatic review without using the daily quota. Oversized PRs keep their size status as the primary explanation.

Author replies count as new review work when they address the connected reviewer and follow the last handled turn. A handled reply remains visible in PR details as a historical trigger and loses its priority. The queue shows the current focus and the last status sync. A current merge conflict takes priority over a passed required CI check or an earlier approval. When another reviewer opens a newer unresolved thread after the connected reviewer's own review, automatic follow-up yields to that thread until a fresh author mention or direct response requests this reviewer's attention, or the user starts a manual review. The PR remains visible in the tracked list.

An open, current inline thread still awaits the author if the connected reviewer started it and has the latest substantive turn. A later quiet review or an approval does not close that thread. The queue links to the unanswered comment. An author reply, resolved or outdated thread, or a new actionable review request updates the current focus.

The worker opens a Reviewer-owned session for the configured review provider. The provider requests repository files in bounded turns, and the worker resolves them from the exact PR head or base. Every provider uses the same file-read contract. Reviewer holds source bytes in memory during the session. With Codex, the worker starts a persistent local Codex thread and resumes that same thread for evidence and the verdict. The default project directory is `~/Documents/Codex/reviewer` and workers can override it with `REVIEWER_CODEX_PROJECT_DIR`. Codex manages the chat transcript and its lifecycle. For Codex the first turn includes a standalone clickable PR URL, the exact head SHA, and paths to the cached profile and language-specific review rules. Later turns reference the current phase instead of replaying the rules. An isolated read-only evidence tool serves metadata, patches and source files in pages. The worker uses the workspace language for the prompt and retains English for published GitHub comments. Automatic approval requires a complete read of the diff and the cached rules. Reviewer stores the native thread ID so the operator can open the same chat on the worker host. The worker uses the local Codex app-server to set a title containing the PR number and to place the thread in the `reviewer` sidebar section. It reuses an existing section or creates one when absent. Older Codex builds without section support can still complete the review and save its chat. The latest result retains the session ID and evidence paths and statuses within the existing review history retention policy. The worker checks for current head and publishing settings before submitting to GitHub. Incomplete source evidence prevents approval.

Approval, required CI and merge conflicts are independent facts on tracked PRs. The worker refreshes conflicts even when only the base branch advances. The queue displays a known conflict alongside approval and CI badges. A complete, positive code review can publish an approval while required checks are queued or running. The approval body says that CI is pending. Failed, cancelled, or unavailable required checks still hold automated approval. Existing quiet reviews held solely by pending CI can be reassessed once on the same head. CI finishing does not create a second approval on the same head. Approval publication is tied to the reviewed head. The worker rechecks the head and mergeability before publishing, and reuses an approval already recorded by the connected account for that head. A new head can be reviewed automatically. If the connected account’s latest decisive review is still an approval, a positive result for the new head stays a draft for optional manual publication. A fresh request can trigger another review while the existing approval still stands.

If source evidence is incomplete, the worker keeps the current commit and trigger queued for another attempt with bounded backoff. It displays an incomplete review, excludes the attempt from completion counts, and defers publication. A missing Python module file can resolve to its package entry point at the same revision within the existing evidence budget.

The configured review diff limit also caps source evidence independently for the PR head and the base revision. Comparing a base file leaves the head budget available for the changed implementation and its callers. The worker still limits the number of files and checks blob sizes before fetching their contents.

## Self-improvement publication

In publish mode, the worker checks the current main branch and open PRs before
validating a proposal and checks again before publishing. The assessment uses
recent main commits and open PR summaries. Publication decisions use the
candidate patch and the current Git trees. A plan links to the existing PR or
records the main commit where the change was verified when the change is
already present. A changed base requires a fresh candidate and validation.

Small, deterministic fixes and UI or usability changes can go directly to main
after the checks required for their files pass. The worker uses a bounded scope
for automatic publication. Changes to behavior outside that scope and plans
with an open decision require human review. A plan with an open decision must
receive approval before implementation. PR publication uses a shared ref for
the same patch and base, and a lease prevents another worker from replacing it.

## Slack channel intake

A Worker may poll a configured public Slack channel with a local user OAuth token. It verifies the workspace and recipient before searching and checks the exact channel ID on each result. Exact personal mentions go through the existing PR intake policy. Channel PR links go through the existing Review Day window and project filters. Slack content is treated as data. The scheduler limits each scan to eight pages, keeps a 30-minute indexing overlap and advances checkpoints only after ingestion. The scheduler records status, timing, and traffic through the standard periodic job interface.

A Worker can instead call its authorized Codex Slack plugin every 15 minutes. The Worker uses Slack tool receipts with the configured account, channel, and time bounds. It imports PR links and direct mentions through the same channel rules. One-to-one direct message searches only return a count to Reviewer, with a null count when the query could not be verified. The Worker reports partial or failed scans through its periodic job.

The Worker checks Review Day queue admission after saving imported channel shares. It retries existing unprocessed shares during the active window even when the Slack cursor has already moved past them. Posting an eyes reaction is a separate, bounded action for the configured channel and message timestamp. Only confirmed reactions are recorded as sent. Failed reactions remain available for retry and do not gate GitHub review.

After its approval, the Worker rechecks the current GitHub head and the review receipt before sending a check mark to the original Slack message. The check mark is independent of the eyes reaction. The Worker keeps a confirmed receipt per message and relies on Slack's idempotent reaction API if delivery must be retried.

### LMCache approval gates

Review LMCache/LMCache code and publish actionable findings while design or performance evidence is pending. Changes to the public contract of an existing core module require the core maintainers' design confirmation. Reviewers should flag specialized branches on concrete L1/L2 types in general flows. Private implementation and new modules can follow normal review. Performance changes require a baseline and candidate run using the same tmbench InferenceX-AgentX workload and configuration, with the launch script attached. Microbenchmarks are supplemental.

Require tmbench for explicit performance claims or concrete changes to steady-state serving latency, throughput, or resource use. Small correctness or test fixes with an unchanged public interface follow ordinary review when they preserve steady-state serving behavior. For example, waking an eviction worker promptly during shutdown while preserving the normal polling cadence can be covered by targeted tests and CI. Judge the behavior in the diff even when the change is small. When the classification rule changes, the normal sync reopens eligible quiet benchmark holds on the current head for reassessment. Explicit performance titles still require benchmark evidence.

A repository maintainer can record that Yihua and Weishu have reviewed a design by posting a standalone line `Reviewer-Design-Approved: <full-head-SHA>`. A maintainer who has verified the workload, matched configuration, and launch script can post `Reviewer-Tmbench-Verified: <full-head-SHA> <full-base-SHA> <baseline-run-url> <candidate-run-url>`. A new commit invalidates evidence for the previous head. A changed baseline invalidates the performance comparison. The worker rechecks approval gates just before publication.

The worker queues performance comparisons for community PRs. In the local worker configuration, set `runtime.lmcacheBenchmarkCommand` to an absolute path to a trusted executable that submits both runs through your tmbench installation. It receives one JSON argument containing `id`, `url`, `head`, `base`, `workload`, and the H200 and B300 `presets`. The executable must obtain a GPU Desk reservation before accessing any shared GPU, run both revisions under the same serving configuration, attach the launch script and release the reservation. Return one JSON result with `head`, `base`, `workload`, `baselineRun`, `candidateRun`, and `launchScript: true`. The worker accepts distinct `https://bench.tensormesh.ai/runs/…` links only for the exact requested revisions. The job runs independently of code review, limits retries, and retains the current comparison on the PR record. Without a configured executable, the job reports that the tmbench runner is unavailable and the PR remains pending validation.
