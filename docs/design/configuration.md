# Configuration-driven behavior

Keep environment-dependent paths, time intervals, resource limits, providers and repository policy in their appropriate configuration layer. Keep existing defaults and saved values effective on upgrade. Host bootstrap and credentials belong to the instance. Workspace preferences and repository policies belong to the state store. Shared MongoDB settings take precedence over bootstrap defaults after initialization. SQLite uses its own local state.

When adding an operator-facing setting, define its default, valid range, precedence, persistence and behavior on older versions. Expose a control where operators work and extend configuration import/export when the value is portable. Keep credentials, runtime paths and host identity out of portable exports. Validate at the API and preserve old data during import and concurrent operations.

## Author validation downloads

Author jobs reuse Git objects from an earlier checkout for the same repository, including work on another PR, when available. The worker fetches the live branches and verifies their exact commit IDs as usual. Each candidate owns an independent Git object store and checkout. The source is an existing job directory and can be removed once its work is complete. Each tracked PR keeps at most one pointer to its last populated job. Missing local data falls back to GitHub. Set repository `validation.reuseGitObjects` to `false` to disable reuse.

On macOS, LMCache validation reuses already-installed dependencies when the requirements tree, interpreter and installed package versions match the last successful install in the isolated environment. It still builds and checks the native extension in each candidate and baseline checkout. Each environment holds one small receipt. Requirement changes, missing packages, or interrupted installations trigger a fresh dependency check. Set repository `validation.reusePythonDependencies` to `false` to run dependency installation on every validation.

## GitHub polling and CI log reuse

The review, author and approval pollers keep their configured discovery intervals. Each batch first reads PR state, commit IDs, recent review or comment metadata, and compact check identities and states. A changed summary, new notification, manual refresh, expired cache entry, or incomplete check list triggers the existing detail query in that poll. The metadata cache holds up to 128 PRs for ten minutes. Exact-head and conversation checks still run where required by the workflow.

The worker shares completed CI log excerpts across incident analysis and author maintenance. The cache key includes the provider and exact job execution ID. GitHub Actions and Buildkite give rerun jobs new IDs. Concurrent requests for one execution share one download. Only successful excerpts are cached. The default bounds are 256 entries, 2 MiB, and six hours. Configure `runtime.ciLogs.maxEntries`, `maxBytes`, or `ttlMs` on the worker. The cache is in memory and is discarded on restart.

## Review diff budget

**Connections & settings → Tracking rules → Review diff budget** sets a total of 16–1024 KiB for the UTF-8 file patches sent to the review model. The default is 320 KiB. Saved workspace settings take precedence over `defaults.reviewDiffMaxKiB` and are portable through configuration import/export. Existing `runtime.reviewDiffMaxBytes` overrides are used as the default in whole KiB unless a new default is provided. A model can still enforce its own context limit. Raising the budget makes changes waiting solely on the earlier budget eligible to retry immediately.

## Codex executable selection

The worker uses `REVIEWER_CODEX_BIN` when set. On macOS, if the only discovered default is the OpenAI standalone installation under `~/.codex/packages/standalone`, or Codex is absent from the service PATH, prefer the executable bundled with ChatGPT.app when available. This lets the worker use the desktop CLI generation with the matching model catalog. A different executable on PATH remains the default for that installation. Linux workers use their service PATH. Executable selection leaves the saved model and reasoning effort intact.
