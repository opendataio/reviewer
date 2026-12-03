# Periodic job visibility

Register service-owned periodic work with a stable ID and make its owning service, most recent start and finish, next planned check, status and concise result visible. Show the check interval even when individual records use their own due dates. Avoid overlapping a job with itself. A paused or unavailable scheduler should expose that state instead of reporting a successful run.

Publish a bounded snapshot to the administrator, with one row per configured job. Keep user tasks and PR contents out of summaries. Prefer stable outcomes and sanitize details exposed when an operation fails. Display stale or unavailable snapshots explicitly. Internal process watchdogs that cannot share the service scheduler have their own health or presence data and should be listed when instrumented.

The worker refreshes approval brief PR status from GitHub in bounded batches. This refresh updates merge state, auto-merge, current-head CI and review requests independently of the saved brief. The administrator displays the stored snapshot. Failed refreshes preserve and label the last known status.

In **Activity → Periodic jobs**, each registered job shows its effective check interval. The interval editor accepts seconds and can restore the host default. Per-role overrides are stored in the `config / periodicIntervals` record and travel with configuration exports. Changes rearm only the affected timer. A run already in progress finishes normally. Worker heartbeats, instance heartbeats, and the traffic sampler have tighter bounds to keep offline and freshness detection reliable.
