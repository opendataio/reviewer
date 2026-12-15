# Periodic job visibility

Register service-owned periodic work with a stable ID and make its owning service, most recent start and finish, next planned check, status and concise result visible. Show the check interval even when individual records use their own due dates. Avoid overlapping a job with itself. A paused or unavailable scheduler should expose that state instead of reporting a successful run.

Publish a bounded snapshot to the administrator, with one row per configured job. Keep user tasks and PR contents out of summaries. Prefer stable outcomes and sanitize details exposed when an operation fails. Display stale or unavailable snapshots explicitly. Internal process watchdogs that cannot share the service scheduler have their own health or presence data and should be listed when instrumented.

The worker refreshes approval brief PR status from GitHub in bounded batches. This refresh updates merge state, auto-merge, current-head CI and review requests independently of the saved brief. The administrator displays the stored snapshot. Failed refreshes preserve and label the last known status.

In **Activity → Periodic jobs**, each registered job shows its effective check interval. The interval editor accepts seconds and can restore the host default. Per-role overrides are stored in the `config / periodicIntervals` record and travel with configuration exports. Changes rearm only the affected timer. A run already in progress finishes normally. Worker heartbeats, instance heartbeats, and the traffic sampler have tighter bounds to keep offline and freshness detection reliable.

| Default interval | Jobs |
| --- | --- |
| 10 seconds | Local SQLite AI task queue |
| 1 minute | Author maintenance, CI failure scan |
| 2 minutes | Version check, connection verification, GitHub identity verification, self-improvement scheduler, review queue sync |
| 15 minutes | Review Day report scheduler, author workspace cleanup |

Opening or reloading Connections & settings also requests a connection and GitHub identity check. Author maintenance follows feedback, conflicts and CI on your own PRs. Slack and GitHub identity mapping is maintained separately. Pending mappings prefill the available candidate login and known Slack profile names for confirmation. The version handoff checks for an idle service independently of the GitHub version check. After release validation, the handoff cancels the current Review Day refresh and preserves the saved board. The replacement worker starts a fresh sync when tracking and the Review Day window are active. Reviews, publication and other protected work drain before restart. The Review Day report scheduler checks the saved window on Worker startup and at the configured interval. A window saved with automatic reporting enabled before its end remains eligible for catch-up after a prolonged outage. Saving a past window does not authorize automatic publication. A manual request can publish it. The report uses the original window as its data cutoff. Its persisted job and destination-page receipt prevent repeated publication. Final reports are unique per duty date and reviewer on the destination page, including historical reports whose recorded end times differ. A backfill is inserted by duty date.

Run now starts a run without moving the next scheduled check. Repeated requests while a run is in flight are coalesced. Cancel signals the active run to stop and leaves it in the cancelling state until it has settled. An external write that has already started may still complete.

Per-job network counters show the latest run and the cumulative bytes since tracking began. These figures estimate HTTP payload bytes and bytes sampled for owned child processes. Short-lived child connections and network traffic outside a job’s scope may be absent. The service stores a bounded counter record per registered job on its own host and includes the counters in the status snapshot.

GitHub queue sync retries temporary read failures twice within the current run. Rate-limit responses can defer subsequent calls until the existing cooldown expires. GitHub writes retain their existing receipt and retry rules. The queue banner reports the failed PR or discovery operation and a reason based on known GitHub CLI errors, without publishing raw command output. It keeps the prior result during a retry and clears after a successful sync. Polling errors stay out of the activity feed, and other repeated GitHub activity errors use the existing coalescing window.
