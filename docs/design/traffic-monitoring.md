# Reviewer traffic monitoring

The macOS worker samples socket upload and download counters for its own process tree, including Git, coding agents, and validation tools. It includes loopback connections to known proxy ports while excluding other loopback sockets, such as the local dashboard connection. Proxy ports are discovered from macOS system proxy settings and the process environment. The monitor stores aggregate byte counts. It does not store process names, endpoints, request content, or credentials.

Current speeds use the latest observed sample interval. Chart points are average bytes per second over the observed portion of each minute. The chart leaves gaps for periods without samples. The cumulative counts start when monitoring begins or the operator clears them. They are estimates. Connections or children that begin and end between samples can be missed, and bytes already sent before monitoring starts cannot be reconstructed.

## Configuration and retention

The worker setting `runtime.traffic.enabled` defaults to `true`. `sampleSeconds` defaults to 2 and accepts 1–10. `historyMinutes` defaults to 1,440 and accepts 15–1,440. `proxyPorts` accepts up to 16 additional local proxy ports. Changes apply on worker restart. Workers on other operating systems report that collection is unavailable.

A single local checkpoint persists each worker's cumulative counters and bounded minute history across restarts. A graceful shutdown saves pending data. An abrupt exit can lose data since the last checkpoint. The Traffic page can clear history and reset the counters together.

A shared worker publishes changes in batches on its traffic checkpoint, which runs every ten seconds. MongoDB holds at most eight worker snapshots with 48-hour expiry. The administrator reads only the selected shared worker's data and fetches chart updates only while the Traffic page is open. An offline worker's most recent totals can still be displayed while its snapshot is retained. Administrators clear counters by queuing a command for the measured worker. The command confirms the selected source ID before resetting its local and shared copies.

The Traffic sampler appears in Activity → Periodic jobs. It continues recording transport activity when automatic PR follow-up is paused.

## Bounded polling reads

The queue and author views share overlapping PR metadata requests. Review and author discovery request only PR numbers and repository names. Queue notification reads resume from the last successful scan with a 30-minute overlap. Review Day discovers candidate numbers using a compact search and shares recent discussion evidence with the assigned PR list. It refreshes live merge and CI status each time and refreshes discussions when their signatures change or their cache entries expire. The scheduled Slack job invokes the two required tools through the Codex app-server without starting a model turn. It closes the Codex process after the queries finish to avoid background traffic between runs. It stores scan timestamps and repeats a short overlap after restart. These changes preserve the scheduled intervals.

Periodic GitHub counters use bytes decoded by the GitHub CLI. Process-tree counters for Codex are sampled socket bytes. The two sources measure different layers. The accumulated totals span multiple runs and persist across restarts.
