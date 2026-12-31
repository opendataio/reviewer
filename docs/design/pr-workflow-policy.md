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

The worker checks the changed-line limit at automatic admission. Once recorded, admission survives new heads, base updates and size-limit changes while the PR remains tracked. Existing automated review drafts or history can carry admission forward. Oversized requests stay tracked and a later sync admits them if the diff shrinks and the other rules allow it. Review now can start the selected PR regardless of diff size or global automatic-review pause, without admitting an oversized PR to automatic follow-up. Current-head and incomplete-diff publication checks still apply. With Codex, changed-line count is the only configured size limit. Providers that rely on supplied patches use the workspace review diff budget. If GitHub cannot supply a complete patch, the request stays pending and is retried with bounded backoff. Older unposted quiet reviews based on incomplete diffs are eligible for reassessment.

When a tracked request needs manual review, the API reports a reason from the same initiating request and quota policy used for admission. A GitHub comment or PR description that mentions the connected reviewer first follows the single-recipient rule. Ordinary senders use the daily automatic review quota and require manual review once it is exhausted. When an ordinary sender mentions the reviewer later in a group, the request remains available for optional manual review, as does an ordinary Slack request. VIP requests qualify for automatic review without using the daily quota. Oversized PRs keep their size status as the primary explanation.

Author replies count as new review work when they address the connected reviewer and follow the last handled turn. A handled reply remains visible in PR details as a historical trigger and loses its priority. The queue shows the current focus and the last status sync. A current merge conflict takes priority over a passed required CI check or an earlier approval. When another reviewer opens a newer unresolved thread after the connected reviewer's own review, automatic follow-up yields to that thread until a fresh author mention or direct response requests this reviewer's attention, or the user starts a manual review. The PR remains visible in the tracked list.

An open, current inline thread still awaits the author if the connected reviewer started it and has the latest substantive turn. A later quiet review or an approval does not close that thread. The queue links to the unanswered comment. An author reply, resolved or outdated thread, or a new actionable review request updates the current focus.

With Codex, the worker starts a persistent session with a standalone PR link, the exact head, and paths to the cached language-specific rules and review profile. Codex requests the diff and source through a read-only GitHub evidence tool scoped to that PR and its head and base revisions. The worker does not prefetch the diff or select source files for Codex. The tool pages results and records when Codex has read the full diff. The worker uses changed-line metadata for admission and checks the reviewed revisions, inline anchors, publishing settings, and existing review receipts before it publishes. Codex owns the analysis and uses the workspace language for its review. Published comments remain in English. The worker still saves the native thread ID and places the session in the Reviewer sidebar section when the local Codex app supports it.

Approval, required CI and merge conflicts are independent facts on tracked PRs. The worker refreshes conflicts even when only the base branch advances. The queue displays a known conflict alongside approval and CI badges. A complete, positive code review can publish an approval while required checks are queued or running. The approval body says that CI is pending. Failed, cancelled, or unavailable required checks still hold automated approval. Existing quiet reviews held solely by pending CI can be reassessed once on the same head. CI finishing does not create a second approval on the same head. Approval publication is tied to the reviewed head. The worker rechecks the head and mergeability before publishing, and reuses an approval already recorded by the connected account for that head. A new head can be reviewed automatically. If the connected account’s latest decisive review is still an approval, a positive result for the new head stays a draft for optional manual publication. A fresh request can trigger another review while the existing approval still stands.

If source evidence is incomplete, the worker keeps the current commit and trigger queued for another attempt with bounded backoff. It displays an incomplete review, excludes the attempt from completion counts, and defers publication. A missing Python module file can resolve to its package entry point at the same revision.

For providers that rely on a supplied evidence packet, the configured review diff limit also applies to source evidence independently for the head and base. It does not limit the size of the diff or source Codex can request.

## Review Day Slack approval reactions

The Worker resolves a check against the current Slack message's own text, matching the exact channel and timestamp. The structured Slack response supplies the text independently of attachments and replies. A verified approval on GitHub's current head is required. An existing check from the connected Slack account is reused. Only a receipt verified against the body can suppress later checks for other PRs on that message. Legacy receipts preserve their original task history.

## Fork CI workflow approval

`pr-policies.json` maps a repository's PR template heading and CI checkbox values to its trusted workflow paths. A worker can override the mapping in `repositoryPolicies.<owner/repo>.workflowApproval`. The default LMCache mapping uses the Python, CPU device, and Rust selections under **CI scope after "Ready for review"** for Code Quality. Additional workflows require an explicit mapping. Projects without a mapping have no automatic workflow approval.

Automatic approval requires a standing write-access review of the exact head, the matching selection in the current PR description, and a GitHub fork run still awaiting approval for that PR and head. The worker rechecks the approval, selection, and run before posting. Queued, running, and previously approved runs continue normally. Changes to workflows, local Actions, or GitHub CI scripts require manual approval. Existing tracking and pause settings apply.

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

During the saved Review Day shift, the queue and Review Day pages warn when Slack intake is disabled, paused, unavailable on the worker, failing, or overdue by two poll intervals. Coverage uses the successful cursor for the active shift. GitHub sync and worker presence alone do not prove Slack coverage. Reaction delivery failures are visible independently of PR intake.

A Worker may poll a configured public Slack channel with a local user OAuth token. It verifies the workspace and recipient before searching and checks the exact channel ID on each result. Exact personal mentions go through the existing PR intake policy. Channel PR links go through the existing Review Day window and project filters. Slack content is treated as data. The scheduler limits each scan to eight pages, keeps a 30-minute indexing overlap and advances checkpoints only after ingestion. The scheduler records status, timing, and traffic through the standard periodic job interface.

A Worker can instead call its authorized Codex Slack plugin every 15 minutes. The Worker uses Slack tool receipts with the configured account, channel, and time bounds. It imports PR links and direct mentions through the same channel rules. One-to-one direct message searches only return a count to Reviewer, with a null count when the query could not be verified. The Worker reports partial or failed scans through its periodic job.

The Worker checks Review Day queue admission after saving imported channel shares. It tracks open PRs held by the size limit so later revisions can qualify. Review Day and the PR queue show the changed lines and limit, including the counted lines when a repository exclusion applies. Review now overrides the size hold for the selected PR. It retries existing unprocessed shares during the active window even when the Slack cursor has already moved past them. Posting an eyes reaction is a separate, bounded action for the configured channel and message timestamp. Only confirmed reactions are recorded as sent. Failed reactions remain available for retry and do not gate GitHub review.

After its approval, the Worker rechecks the current GitHub head and the review receipt before sending a check mark to the original Slack message. The check mark is independent of the eyes reaction. The Worker keeps a confirmed receipt per message and relies on Slack's idempotent reaction API if delivery must be retried.

### LMCache approval gates

Review LMCache/LMCache code and publish actionable findings while design or performance evidence is pending. Changes to the public contract of an existing core module require the core maintainers' design confirmation. Reviewers should flag specialized branches on concrete L1/L2 types in general flows. Private implementation and new modules can follow normal review. Report new actionable code findings in inline comments even when design confirmation or benchmarks remain pending.

Require tmbench only when a PR changes an L1 API signature or caller-facing contract and explicitly claims a performance improvement. A usable worker runner must be available. If no runner is configured, the executable is unavailable, or the runner reports that it has no suitable test environment, record the skip and let code review and approval continue. A required comparison uses matching tmbench InferenceX-AgentX baseline and candidate runs and the launch script. The normal sync re-evaluates open quiet holds created under older performance rules.

A repository maintainer can record that Yihua and Weishu have reviewed a design by posting a standalone line `Reviewer-Design-Approved: <full-head-SHA>`. A maintainer who has verified the workload, matched configuration, and launch script can post `Reviewer-Tmbench-Verified: <full-head-SHA> <full-base-SHA> <baseline-run-url> <candidate-run-url>`. A new commit invalidates evidence for the previous head. A changed baseline invalidates the performance comparison. The worker rechecks approval gates just before publication.

The PR queue, Review Day, and PR details show outstanding design and benchmark evidence for the current revision. The benchmark hold shows whether an available worker can run the comparison and whether its current attempt is queued, running, waiting to retry, or finished. Administrators receive runner availability from the worker without its executable path.

The worker queues qualifying performance comparisons. In the local worker configuration, set `runtime.lmcacheBenchmarkCommand` to an absolute path to a trusted executable that submits both runs through your tmbench installation. It receives one JSON argument containing `id`, `url`, `head`, `base`, `workload`, and the H200 and B300 `presets`. The executable must obtain a GPU Desk reservation before accessing any shared GPU, run both revisions under the same serving configuration, attach the launch script and release the reservation. Return one JSON result with `head`, `base`, `workload`, `baselineRun`, `candidateRun`, and `launchScript: true`. The worker accepts distinct `https://bench.tensormesh.ai/runs/…` links only for the exact requested revisions. The job runs independently of code review, limits retries, and retains the current comparison on the PR record. If the execution environment cannot run the comparison, the runner may return `{"status":"unavailable"}`. The worker records this for the current head and base and re-evaluates the approval gate.

### Review quality and convergence

Workspace settings apply to both queue and manually initiated assessments. The worker
inherits the defaults in `review-quality.mjs` on upgrade. Settings transfer carries
the same keys. The following flags default to enabled.

- `scopeReview`, `compareReviewBase` and `batchFindings` ask for one focused first
  assessment against the stated goal, linked issue and base. `focusRecheck` limits
  new public findings on later rounds to regressions in revisions.
- `semanticDedup`, `respectDisputes` and `blockersOnly` keep equivalent feedback,
  contested scope and optional work private. Exact repeats are always held.
- `secondOpinion` runs an independent, tool-free assessment of proposed feedback
  using the configured provider, discussion and available patch excerpts.
  If disabled, semantic checks depend on the drafting model. Missing or malformed
  enabled assessments and mixed verdicts keep the whole draft for confirmation.
  A held finding never becomes an approval. `approveClean` permits the existing
  approval path only after a positive assessment and all existing guards.
- `reviewRoundLimit` (1–20, default 2) counts distinct marked feedback batches
  by this account across commits, including thread replies. Publication rechecks
  live receipts, policy and author responses. An operator can still publish manually.

Reviewed PRs displays metrics from retained review history. The last 20 assessments
per PR report candidate counts, disagreements and scope classifications. Unknown
classifications are excluded from the denominator. Size delta and elapsed minutes
start at the first instrumented review. Deltas measure correlation only. Self-evolution
receives bounded aggregates for up to 40 PRs, without comment bodies.

Approval briefs show GitHub mergedAt or closedAt for terminal PRs and label the
last status check for open PRs. Missing event dates stay unknown until refreshed.
The existing bounded poll also revisits merged records missing their merge time.
The summary check timestamp can advance even when the brief is unchanged.

## Review Day chart selection

A point or count filters the board to the distinct PRs contributing to that series
through the selected time. Use the same first qualifying events as the cumulative
chart, including Slack share timing. Keep the project scope, reset conflicting
list filters, and allow clearing the selection. The selection is local to the
current window and requires no extra GitHub requests.

During an active shift, scheduled and manual discovery both look back the
configured number of days for small open, non-draft PRs. Check additions plus
deletions before fetching details. Approval discovery is independent of size.
Trend counts and reports still use only events in the duty window.

Review Day, Assigned, and queue actions use the same manual dispatch path.
During a global pause an explicit Review now request starts only the selected
PR and saves a draft by default. The queue can separately enable follow-up for
manually selected PRs. The worker stores a non-portable authorization ID in
settings and on each PR explicitly selected while enabled. Existing requests
require explicit adoption by PR ID and matching manual draft version.
Turning the option off invalidates all prior selections, including on re-enable.

While automatic review is paused, selected PRs can run on new commits, author
responses and CI recovery. Only verified comments may be posted under this
option. Approval, thread resolution, edited drafts and quality holds do not
receive publication permission. Global tracking pause, individual pause and
disabled scanning take priority. Ordinary automatic publication retains its
own separate authorization.

A new click after a head change binds to the current
commit. Codex review session turns use runtime.codexReviewTimeoutMs (default
600000, range 1000 to 3600000 milliseconds), independent of other AI jobs.

For a single PR head, ignore a cancelled check when a later run of the same
workflow replaces the same job name and required status. Preserve failures,
unmatched cancellations and GitHub's merge decision. Approval briefs show
pending required check names while the replacement is queued or running.
