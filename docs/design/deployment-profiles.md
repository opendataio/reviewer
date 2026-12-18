# Deployment profiles

On a macOS instance managed by launchd, open Reviewer on its loopback address and use **Deployments → Switch this instance**.

| Profile | Role | Storage |
| --- | --- | --- |
| Local SQLite Worker | Worker | SQLite in this instance's state directory |
| Shared MongoDB Worker | Worker | The configured shared MongoDB database |
| Shared MongoDB Administrator | Administrator | The configured shared MongoDB database |

The switch changes the current instance. The port, state directory, and launchd job stay the same. Other instances keep their own profiles. Hosted cloud administrators keep their dedicated administrator startup path. The private mobile ingress is available in the administrator profile when configured.

## Configuration and data

The managed launcher reads the saved profile after loading the instance's environment. A supplied MongoDB connection URI is saved locally with mode `0600`. The UI receives only whether a URI is configured. An existing URI is reused when returning to either shared profile.

The first MongoDB-to-SQLite switch copies the shared `records` collection into the local database within the existing record count and size limits. The copy preserves row order and retention timestamps, and starts automatic tracking paused. An existing local database is reopened with its own settings and records. MongoDB and SQLite keep independent changes. Shared commands, instance registrations, and traffic history stay in MongoDB.

## Restart and recovery

The service waits for active work to finish, preflights the selected storage, and restarts its launchd job. During the handoff the page shows progress. A helper verifies the new instance reports the selected role and storage through `/health`. If startup fails it restores the previous profile and verifies the previous service. Storage preflight errors leave the running instance in place. An active release install and a profile switch cannot run concurrently.

The deployment-profile tests cover trusted launcher overrides, data copying, restart, and rollback. With a disposable launchd job and MongoDB database, validate all three profiles on the same loopback endpoint and check that switching back reopens the original data.

For a macOS integration run, use a native MongoDB binary if Docker’s Linux kernel falls in the incompatibility range documented in the [MongoDB production notes](https://www.mongodb.com/docs/manual/administration/production-notes/). Keep the fixture database on loopback with a temporary data directory.

A cold MongoDB load can exceed 30 seconds on a slow link. Negotiate zlib unless
the URI specifies compressors. Allow 210 seconds for the records cursor, 230 for
snapshot requests and 240 for bootstrap. Managed update health checks allow
270 attempts so a cold start can finish before rollback. Ordinary command and
write acknowledgement deadlines stay short.
