# Developer guide

## Run and verify a change

Use Node.js 24 or later. Install dependencies with `npm ci` and run `npm test`. Run `npm run test:browser` for workspace UI changes and `npm run test:cloud:browser` for the cloud sign-in or setup UI. Set `REVIEWER_TEST_CHROME` to an installed Chrome or Chromium executable. Use a disposable database for `npm run test:mongodb` and optional cloud MongoDB tests. Follow the prerequisites in the [README](../../README.md#configuration-updates-and-verification).

On macOS, self-evolution validates candidate JavaScript in a sandbox using Node.js 24 or later from a system or Homebrew path. The known ChatGPT-bundled Node executable can also run from a private copy inside the disposable checkout. Before entering the sandbox, the worker resolves Git from Apple Command Line Tools or the standard Xcode application. The fixture runs that binary directly so the Git launcher does not need its host cache or the Xcode build service. A sandbox startup failure is retried with the saved candidate and bounded backoff.

The self-evolution browser fixture runs Chrome and its helpers inside Reviewer’s macOS sandbox. Chrome's nested sandbox cannot start there, so only this fixture hands isolation to Reviewer’s outer profile. Chrome gets a short, disposable home and profile socket path, loopback networking, and its Mach rendezvous service names. Run ordinary browser tests without the isolated-fixture flag so Chrome uses its own sandbox.

Develop with a temporary state directory, a separate port, and SQLite by default. Exercise MongoDB when changing its queue, persistence, or worker/admin coordination. Keep secrets in the host connection environment. When changing the service, verify `/health`, the running commit, storage engine and role after restart.

## Find the normal entry points

| Area | Entry points |
| --- | --- |
| HTTP API and jobs | [server.mjs](../../server.mjs), [background.mjs](../../background.mjs) |
| Administrator sign-in and MongoDB command queue | [cloud-admin.mjs](../../cloud-admin.mjs), [admin-control.mjs](../../admin-control.mjs) |
| Worker review, author maintenance and CI | [review.mjs](../../review.mjs), [author.mjs](../../author.mjs), [ci-incidents.mjs](../../ci-incidents.mjs) |
| Model providers and task execution | [model.mjs](../../model.mjs), [task-agents.mjs](../../task-agents.mjs) |
| State, retention and config transfer | [store.mjs](../../store.mjs), [retention-policy.mjs](../../retention-policy.mjs), [config-transfer.mjs](../../config-transfer.mjs) |
| Workspace and translations | [public/app.js](../../public/app.js), [public/i18n.js](../../public/i18n.js) |

The administrator handles web access, settings and database commands. The worker calls GitHub, runs coding tools and validates changes. When diagnosing a PR, inspect the current head, discussion turns, actual CI attempts, the last worker decision, and whether new evidence should requeue it.

## Design and publication

Read the [design index](../design/README.md) before changing a contract. Use focused commits. When the user asks to publish changes to this repository, use the default `main` branch and verify the remote SHA, unless they specify a PR or branch. To deploy, follow the [cloud guide](../cloud-admin.md) or use the managed updater on the selected worker. Treat updating a running service as a separate action from publishing a commit.

For GitHub release checks, use the host trust store as well as the Node defaults. Managed staging and history refresh must work with the same verified certificates as the service. If a Docker-hosted MongoDB fixture refuses to start, check the [MongoDB kernel compatibility notes](https://www.mongodb.com/docs/manual/release-notes/8.0/) or use a native disposable MongoDB executable.
