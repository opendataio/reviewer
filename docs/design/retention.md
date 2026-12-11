# Bounded storage and cleanup

Every persisted record type and table has a finite default. Choose TTL, least recently used, first in first out, or a stricter domain-specific cap. Give operators a configurable policy and a manual cleanup path with accurate results. Define which time field controls aging and which clock owns it. Use one authoritative policy for MongoDB and SQLite where semantics match. Continue to enforce byte and global entry budgets when TTL is disabled.

Active tasks and durable deduplication state need protection from eviction. Apply a finite cap and refuse further growth when removal would risk duplicate effects or lose active work. Explain how an operator can safely delete eligible records, including what can be rediscovered or requeued afterward.

Account for data outside table rows, such as worktrees, logs, release archives, and in-memory caches. Specify the owning process and lifecycle at the point of introduction. Exercise default limits, config changes, existing records, partial failures and manual cleanup with disposable data.


From **Data management**, configure the maximum entries and TTL for application record buckets, MongoDB administrator command history and offline instances. Administrator history defaults to 100 terminal commands and seven days. Offline instances default to 100 entries and two days. The live-instance cap protects admission. Pruning only removes offline instances. The runtime lease is a fixed singleton required by the command protocol. It may be cleared once stale. AI task history defaults to the latest 20 entries and 30 days. Its limit and TTL are configurable, with pending and running queue limits enforced independently.


## Author maintenance workspaces

Each Worker owns the `author-jobs` directory under its configured state directory. The **Author workspace cleanup** periodic job runs at startup and every 15 minutes. Run it manually from **Connections & settings → Periodic jobs**. Set `runtime.authorWorkspaceRetention` on the Worker to change the defaults of 48 hours, 24 directories, and 8192 MiB. Aging uses the checkout directory's modification time. The job removes expired and surplus checkouts first, then evicts the oldest remaining eligible checkouts until the allocated-space budget is met.

Cleanup yields while author maintenance or a shared CI repair is using checkouts. Current unpublished candidates and outstanding publication receipts protect their workspaces even across Worker restarts. If those protected directories fill the budget, new checkouts wait until publication finishes, the protected work is superseded, or the budget is increased. Existing checkouts stay usable for publication and validation. Cleanup only handles Reviewer-managed names inside this Worker's directory and does not follow symbolic links. An interrupted deletion can be resumed on the next run. Unreferenced Git checkout data is re-created on demand, preferably using objects from a retained checkout.
