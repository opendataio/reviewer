# PR workflow policy

Projects can choose when an author PR leaves Draft and whether Reviewer's verified fix should request a new review. The worker runs the policy in automatic author mode. The administrator configures it through Projects and shows the worker's recorded state.

## Configuration

The defaults live in `pr-policies.json`. The instance can override them in `repositoryPolicies.<owner/repo>.authorFollowup`. Saved repository settings take precedence and travel with the project in configuration export and import. Existing projects inherit defaults for missing fields.

| Field | Values |
| --- | --- |
| `draft` | `readyAfterFix` (default) or `keepDraft` |
| `reviewRequest` | `addressedReviewers` (default) or `off` |
| `protectedTitlePattern` | Case-insensitive regular expression, with `do not merge` and `ci only` in the default |

## Author workflow

The worker keeps repairing and validating actionable feedback on Draft PRs. It records a handoff for the precise commit after it pushes a verified feedback or CI fix through the automated author workflow. A rebase by itself leaves the Draft state alone. For an eligible Draft, the worker can mark it ready while CI is pending so draft-gated jobs can start. A review request waits for the current required CI to pass or GitHub to confirm there are no required checks.

Before publishing a state change or a review request, the worker checks authorization, the current head, ownership, conflicts and fresh feedback. It uses GitHub's review request action for reviewers whose feedback the patch addressed. Existing requests and reviews submitted after the fix suppress duplicate notifications. The durable handoff is stored on the existing PR row. Pauses and policy changes are respected on retry. A new head invalidates an older handoff.

The policy chooses behavior. The worker owns exact-head checks, candidate validation, safe push and permission checks. Review intake, CI classification and other PR workflows have their own existing policies and can adopt this approach independently.

## Review queue and automatic follow-up

The tracked list includes PRs admitted into the review queue. The Automatic follow-up filter shows PRs that pass the worker's maintenance eligibility, configured diff scope and request admission rules. It includes eligible PRs waiting for CI or an author response, and excludes individually paused PRs and requests held for manual review. The Automatic review queue remains the list of scheduled review jobs. Global pause controls execution while preserving each PR's eligibility.

When a tracked request needs manual review, the API reports a reason from the same initiating request and quota policy used for admission. An ordinary GitHub mention addressed to several people and an ordinary Slack request remain available for optional manual review. A VIP request can qualify for automatic follow-up. Oversized PRs keep their size status as the primary explanation.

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
