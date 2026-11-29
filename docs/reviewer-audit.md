# Reviewer product and architecture audit

The dashboard covers review intake, review history, Review Day, assigned PRs, author maintenance, approval summaries, and profile feedback. Its highest-value improvement is to make the next action and its owner visible across these workflows. This audit uses the local dashboard, the repository, isolated GitHub responses, and Chrome. The recommendations below are a staged design for the current local service.

## LMCache delivery plan

| Order | Reviewer workflow | Acceptance |
| --- | --- | --- |
| Shipped | Know which review can run next | The PR queue and worker use the same ordering and quota rules. A PR waiting to retry cannot displace a ready PR. Its retry time is visible, and it returns to normal ordering when due. |
| 1 | Explain any PR from a single activity view | Enter a PR number or open it from any board. See the latest GitHub head, the last trigger, why it qualified or was held, who acts next, the next retry, and links to published work. Include events that were held before intake, such as a group mention with an active reviewer. |
| 2 | Make a Review Day merge decision from evidence | Group PRs by ready to merge, waiting on checks, waiting on author, or waiting on another reviewer. Show binding approvals, reviewer threads still open, and required checks for the current head. When the head or binding evidence changes, mark the recommendation stale until it is refreshed. |
| 3 | Show what My PRs repaired overnight | Put each active repair on a timeline with the base and head, repair attempt, local validation, published commit, and follow-up CI. Group repeated required failures by check and failure signature. Distinguish a base-branch match, a PR-specific regression, and insufficient evidence. A human decision includes the exact question and evidence links. |
| 4 | Improve review quality without reposting | Run profile and model changes on fixed historical cases with no external writes. Measure duplicate feedback, missed author follow-ups, unsupported approvals, and corrections. Show the previous and proposed decision and record which profile version produced each review. |

For each milestone, ship one workflow and replay a fixture covering the failure that prompted it. Prioritize a crash after GitHub accepts a write, a new head during review, a stale approval after an update, and a Review Day window ending during a Slack sync. Keep the live instance on the last verified release while these failure cases run in isolated fixtures.

## Product priorities

| Priority | What gets in the way today | Change and acceptance criterion |
| --- | --- | --- |
| First | A PR can be visible in the queue, Review Day, assigned PRs, and history with different labels. | Add a shared PR activity drawer. Show who acts next, why the PR is in the current view, which head was reviewed, and the most recent external receipt. For the same head, each view should link to the same explanation. |
| First | An empty running view can mean no work, a pause, quota exhaustion, or an integration delay. | Add a queue overview with separate counts for ready, running, waiting on author, and blocked. Show a reason on each blocked row and the next eligible time when known. |
| First | Connection setup and delivery failures are spread across settings, activity, and the Slack bridge. | Give GitHub, Slack, and the model distinct health cards. Show last successful sync, current backlog, and which items can be retried without duplicating a comment. Provide a read-only connection check. |
| Next | The user has to switch pages to find changes that need attention. | Add a personal inbox for new assignments, author replies, approvals with blockers, and failed delivery. Provide saved views and a short summary of changes since the last visit. |
| Next | Suggested close and merge decisions can outlive the evidence that produced them. | Show the evidence time, reviewed head, and blocking conditions. Keep links to GitHub for a human decision. Suggest a follow-up or closure for inactive items and allow dismissing that suggestion. |
| Next | Profile feedback is hard to trace back to a particular rule or review. | Show which rules were active at review time, the source of a proposed rule, and changes since the last accepted profile. Compare a rule revision against historical cases before enabling it. |
| Later | The wide table works on a phone through horizontal scrolling. | Add a compact card view with status, next action, and the PR link. Keep CI and discussion in a disclosure. Design it around checking a queue or acting on one PR while away from the desktop. |

Measure time to find the next actionable PR, the percentage of blocked rows with an explicit reason, and duplicate or unconfirmed external writes. Keep elapsed review time separate from time waiting for the author.

## Target architecture

```mermaid
flowchart LR
    UI[Dashboard views] --> API[HTTP read and command APIs]
    ING[GitHub and Slack intake] --> APP[Application services]
    API --> APP
    APP --> POLICY[Review, assignment and CI policies]
    APP --> DB[(SQLite)]
    API --> READ[View projections]
    READ --> DB
    JOB[Worker runtime and retries] --> DB
    JOB --> APP
    JOB --> ADAPTERS[GitHub, Slack, CI and model adapters]
```

Keep a modular monolith with one local deployment and one SQLite database. Treat the GitHub PR head and integration event IDs as inputs to explicit workflow transitions. Store the next state and its reason together so the queue and board consume identical facts.

| Boundary | Responsibilities and dependency direction |
| --- | --- |
| HTTP and UI | Validate commands and return view-specific projections. Divide the browser code by page and keep shared navigation, localization, and refresh state in the shell. Export stable reason codes with display text supplied by the UI. |
| Application services | Admit work, apply priority, reserve quota, and transition state. Extract review publication from generation, and split author CI attribution from author branch updates. Receive adapters through explicit ports. |
| Domain policies | Use pure functions for scope, readiness, prioritization, write decisions, and closure advice. Do not perform network I/O or read global settings inside a decision. |
| Persistence | Retain compatibility with the current SQLite records while adding versioned migrations. Introduce durable intake IDs, jobs with leases, quota claims, pending external writes, receipts, and failure reasons. Use transactions for state changes that must succeed together. |
| Integration adapters | Return typed outcomes such as rate limited, transient, unavailable, and rejected. Keep GitHub, Slack, CI, and model-specific operations here. Share rate budgets by credential and honor server cooldown signals. |
| Worker runtime | Run bounded queues and reconcile unfinished external writes after restart. Each queue owns its retry policy and health status. Report last success, next retry, oldest pending item, and failures that need attention. |

For a review publication, persist the intended action before calling GitHub. Key it by repository, PR, head, and action or review version. Persist the remote receipt before marking the work completed. After a timeout or restart, look for that receipt before retrying. Recheck head and permissions for each write. The same pattern applies to resolution, CI reruns, and Slack delivery. The database and worker cannot make a GitHub write atomic with a SQLite transaction. Recovery needs reconciliation.

Model output should be a proposal. The application checks allowed actions and evidence before executing it. Move self-repair toward versioned, staged candidates with reproducible checks, a rollback receipt, and explicit approval for policy or permission changes. Avoid making a smoke test the only acceptance gate for generated fixes.

## Migration sequence

1. Put background entry points behind an error boundary, reduce Slack bridge reads to a small response, and fix user-visible state contradictions. These are the changes in this iteration.
2. Introduce shared PR decision facts and a read API for each board. Preserve the current full snapshot during migration. Start with the queue because it exposes the largest number of policy combinations.
3. Move publication and Slack delivery to durable outbox records. Migrate review and author jobs separately. Replay stored test events and compare decisions before routing external writes through the new worker.
4. Split the browser shell by view. Add startup, restart recovery, and mobile cases to CI with fake adapters and an isolated database.

## Verification and remaining gaps

| Check | Scope |
| --- | --- |
| Node syntax and smoke suite | HTTP startup and request protections, durable preferences and review history, quota and priority rules, approval rules, Slack window and bridge shape, background exception handling, and simulated GitHub rate limiting. |
| Chrome on an isolated fixture | Navigation, Review Day sorting and removal, chart hover and legend layout, assigned-PR decisions, rejection after an assignment changes, quota-free admission, delayed and reordered refreshes, connection-loss notice, and workspace time zone. |
| Local service | Health, actual board counts, configured workflows, and Slack outbox inspection. The full dashboard payload at the time of inspection was approximately 690 KB. |

Run `npm test` for the Node suite. Set `REVIEWER_TEST_CHROME` to a Chrome or Chromium executable and run `npm run test:browser` for the repeatable refresh and time-zone regression tests.

Production GitHub writes, Slack delivery, and mobile access over Tailscale require their own end-to-end runs. The Chrome tests use fixture data and send no external messages. An existing Slack outbox item remained pending because the connector could not read the source thread. Keep it pending while the source is unverifiable. A longer soak test should cover overlapping workers, restarts at each external-write boundary, expired leases, duplicate notifications, and partial provider outages.
