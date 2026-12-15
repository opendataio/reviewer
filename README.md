# Reviewer

**English** · [简体中文](README.zh-CN.md)

A workspace for GitHub pull request reviews, CI follow-up, and your own PRs. Run the **worker** where your tools and accounts live; manage it from an **administrator** console on a computer or phone.

![Reviewer desktop workspace showing an assigned pull request](docs/images/workspace-desktop.png)

*Real UI rendered with synthetic demo data. All screenshots below use isolated fixtures, not a production account or database.*

[Architecture](#architecture) · [Get started](#get-started) · [Use the workspace](#use-the-workspace) · [Recovery](#outages-and-recovery) · [Detailed guide](docs/user-guide.md)

## What it does

- Collect review requests from GitHub and an optional Slack bridge, with repository rules, priority queues, quotas, and pause controls.
- Generate reviews as drafts or publish automatically, according to your settings. Avoid consecutive replies from your own account in the same conversation.
- Wait silently for required CI, resume eligible reviews when it passes, and retry failed checks only when there is evidence of a transient failure.
- Show review outcome, current-head required CI, and auto-merge separately: an approved PR can still have failed CI.
- Follow your own PRs, prepare changes in disposable worker checkouts, and validate before publishing when author automation is enabled.
- Manage shared settings, review profiles, queued requests, and deployment instances from a browser.

## Architecture

![Architecture: browser to administrator, shared MongoDB, worker and external services](docs/images/architecture.svg)

### Worker and administrator are different roles

The UI calls the execution role **Worker**; its environment value is `REVIEWER_MODE=reviewer`. The administrator value is `REVIEWER_MODE=admin`.

| Responsibility / dependency | Worker | Administrator |
| --- | --- | --- |
| Discover PRs, inspect GitHub, publish reviews | Yes, using its own GitHub account | No |
| Run a model, Git checkouts, validation, author maintenance | Yes, when enabled | No |
| `gh` and GitHub credentials | Required for GitHub work | **Not required** |
| Codex CLI and login | Required when using the Codex provider | **Not required** |
| Claude Code / Doubao CLI / WorkBuddy Code | Optional agents | **Not required** |
| MongoDB | Required for a shared deployment; SQLite also works standalone | Required |
| Read shared results and submit supported management requests | Yes | Yes, through MongoDB |
| Browser login, HTTPS-facing gateway | Local worker UI is loopback-only by default | Hosted entry point provides sign-in behind HTTPS |
| Local files | Config, credentials, logs, validation workspaces | Its own config/runtime files; hosted mode also stores login secrets and encrypted connection settings |

**The administrator does not execute GitHub or model work.** Supported execution requests are written to MongoDB; the worker claims them and writes back results. No direct administrator-to-worker HTTP connection, SSH access, or shared filesystem is needed. Each host only needs access to the same database, plus the worker's external service access.

“Only reads and writes the database” describes its **execution boundary**, not a diskless deployment. The hosted administrator also serves static assets, authenticates browsers, and stores its own secret/configuration files. Instances report a heartbeat every 5 seconds and appear offline after more than 20 seconds without one. Loading the instance list removes records that have been offline for more than 48 hours. Manual cleanup works while the worker is offline and accepts up to 200 offline instance records per request. Before deleting each record, the administrator rechecks its heartbeat in MongoDB. Cleanup only removes records and leaves services running. Configuration export/preview is handled in the administrator; browser preferences and login/connection actions are not worker commands. Unsupported execution actions are rejected rather than run locally.

### How commands travel

![Sequence showing administrator enqueueing a request, worker claiming it, and results returning through MongoDB](docs/images/command-flow.svg)

| MongoDB collection | Contents |
| --- | --- |
| `reviewer.records` | PRs, drafts, settings, profiles, history, publication and retry receipts |
| `reviewer.admin_commands` | Allowed management requests and pending/running/done/failed status |
| `reviewer.runtime` | Worker heartbeat and shared runtime snapshot |
| `reviewer.instances` | Presence, roles, versions, and heartbeats for deployments |

Use **one worker per database**. Multiple administrators may share it. While the worker is offline, administrators can still read reachable MongoDB and queue supported requests. Pending requests wait for the worker; interrupted or uncertain operations are not blindly replayed.

## Get started

### 1. Try a standalone worker

Install **Node.js 24+**, Git, and the GitHub CLI. Authenticate the GitHub account Reviewer should use. Install and sign in to Codex CLI if you choose the Codex provider; the other built-in provider is Doubao API.

```sh
git clone https://github.com/opendataio/reviewer.git
cd reviewer
npm ci
gh auth login
# With Codex CLI installed:
codex login
npm run setup
npm start
```

Open **http://127.0.0.1:4317/**. Add a repository in **Projects**, then select your model and publishing mode in **Connections & settings**.

A fresh installation uses **SQLite**, **draft mode**, scanning off, and author maintenance off. Enable the automation you want explicitly. Automatic publishing requires scanning enabled and automatic reviews running; changing publishing mode alone does not start the worker's queue.

`npm run setup -- /absolute/path/to/worker-state` and `npm start -- /absolute/path/to/worker-state` select an isolated state directory. SQLite mode can also run without `npm ci`; MongoDB requires the installed driver.

### 2. Connect the worker to MongoDB

For remote administration, first connect that worker to MongoDB. In its state directory, create `connections.env` with mode `600`:

```dotenv
REVIEWER_MODE=reviewer
REVIEWER_STORAGE=mongodb
REVIEWER_MONGODB_URI="mongodb+srv://<user>:<percent-encoded-password>@<cluster-host>/?retryWrites=true&w=majority"
```

Run `npm ci` if needed, then restart with `npm start` and check `/health` for `"storage":"mongodb"` and `"mode":"reviewer"`. Use the connection string supplied by your database service; allow the worker and administrator hosts to reach it. Atlas `readWrite` on the `reviewer` database is sufficient. Keep TLS verification enabled.

Selecting MongoDB opens a separate dataset: **existing SQLite records are not migrated automatically**. Keep the worker's GitHub/model credentials on the worker host.

### 3. Deploy the administrator with browser sign-in

The hosted entry point is **`cloud-admin.mjs`**, started by `npm run start:cloud` or the supplied Docker image. It needs Node/MongoDB access and administrator login secrets, **not `gh`, Codex, Claude Code, or GitHub/model credentials**. Git may be used to fetch source during deployment; it is not an administrator execution dependency.

For a server with Docker Compose, a domain pointing to it, and inbound ports 80/443:

```sh
# From a checkout of this repository:
docker run --rm -it -v "$PWD:/app" -w /app node:24-bookworm-slim node cloud-init.mjs
mkdir -p data
```

The initializer prompts for a password and creates `cloud-secrets/` containing its hash and a separate encryption key. Create `cloud.env`:

```dotenv
REVIEWER_DOMAIN=reviewer.example.com
REVIEWER_ADMIN_USERNAME=admin
```

On a Linux Docker host, prepare the mounted directories and start the supplied HTTPS proxy and administrator:

```sh
sudo chown -R 1000:1000 cloud-secrets data
sudo chmod 700 cloud-secrets data
sudo chmod 600 cloud-secrets/encryption-key cloud-secrets/password-hash
docker compose --env-file cloud.env -f compose.cloud.yml up -d --build
```

Open `https://reviewer.example.com/admin/` → sign in → enter the **same MongoDB connection** as the worker → **Test and save connection** → **Open workspace**. Caddy manages HTTPS. A phone outside the worker's LAN uses this HTTPS address; the worker does not need an inbound public port. This setup does not provision a free cloud server, domain, or database.

![Administrator browser sign-in screen](docs/images/admin-login.png)

![Administrator MongoDB connection setup screen](docs/images/admin-database.png)

MongoDB credentials are saved encrypted with AES-256-GCM. The encryption key lives separately from the encrypted configuration. Preserve both across upgrades; do not commit state or secret files. The gateway supports one deployment-configured administrator account, not multiple user accounts.

See [Cloud administrator deployment](docs/cloud-admin.md) for reverse-proxy configuration, native Node preview, TLS requirements, environment variables, backups, and password recovery.

### 4. Optional: local administrator without web login

On another trusted computer, use a separate checkout/state directory:

```sh
npm ci
npm run setup -- "$PWD/../admin-state"
```

Create `../admin-state/connections.env` with the same URI and:

```dotenv
REVIEWER_MODE=admin
REVIEWER_STORAGE=mongodb
REVIEWER_MONGODB_URI="mongodb+srv://<user>:<percent-encoded-password>@<cluster-host>/?retryWrites=true&w=majority"
REVIEWER_PORT=4318
```

Protect that file with mode `600`, then run `npm start -- "$PWD/../admin-state"` and open `http://127.0.0.1:4318/`. This loopback workspace does **not** provide the hosted gateway's browser login. Use the hosted entry point for remote web access.

## Use the workspace

| Page / control | Typical use |
| --- | --- |
| **Projects** | Set repository scope, review/author options, and activity windows |
| **Review queue / Assigned to me** | Track requests, inspect evidence, request priority review |
| **Connections & settings** | Choose provider, model, quota, concurrency, publishing mode, and pause controls |
| **Approval brief / Reviewed PRs** | Inspect outcomes alongside required CI and auto-merge |
| **Failed CI** | Group failures and inspect retry/diagnosis evidence |
| **My PRs** | Follow your authored PRs; opt into author automation |
| **Review profile** | Maintain the rules and feedback used in future reviews |
| **Deployments** | Check worker connectivity, roles, versions, and online/offline instances |

Start in draft mode, add a PR by URL or `owner/repo#123`, and use **Review now**. Inspect the generated draft before enabling automatic publishing. An administrator queues this request; it does not run the model itself. Worker credentials and CLI connections must be configured on the worker host.

Reviewer avoids back-to-back self-replies in the same PR conversation or inline thread. Bot messages, new commits, and CI changes do not grant another conversational turn. Required CI failures stay silent, with eligible review work resuming after CI passes. Evidence-backed transient retries are limited per head/check and preserve uncertain retry intents.

![Deployments with separate online/offline columns and explicit worker/administrator roles](docs/images/deployments-desktop.png)

Instances send heartbeats every 5 seconds and become offline after 20 seconds without one. Offline records older than 48 hours are pruned when the registry is read. Selected cleanup rechecks freshness in MongoDB; it removes records, not running services, and works even while the worker is offline.

### On a phone

Open the administrator HTTPS URL and sign in. Narrow screens show PR and instance rows as cards. Android Chrome can install the existing administrator as a home-screen app. Phone and worker do not need to be on the same LAN; both the administrator's MongoDB access and the worker's outbound access must remain available.

<img src="docs/images/workspace-mobile.png" alt="English administrator workspace on a phone-width screen" width="320">

### Recheck before asking for human help

In automatic author mode, recoverable errors and “no fix from supplied context” results are reassessed with backoff instead of being treated as final human-only blockers. The worker can restore missing pre-commit and pytest tools in its own isolated environments, refresh stale branches, and collect bounded repository/related-PR context before trying again. The workspace shows queued reassessment with the reason and next attempt. Transient review-publication failures also remain retryable; publication still reconciles receipts and checks conversation turns.

Recovery keeps complete bounded local-validation logs with source/candidate/base commits. It summarizes failed hooks or timeouts instead of displaying a truncated list of passing hooks. The worker checks for a compatible validation Python and can reuse an installed interpreter through private shims; it does not change the system Python. The DCO check excludes merge commits. Reviewer can add missing sign-offs to ordinary commits attributed by GitHub to the authenticated owner, in the disposable candidate checkout. Normal validation and the original-head push lease still apply. For repositories using the Rust hooks, non-Rust changes skip only `rust-fmt` and `rust-clippy`. Rust changes use a compatible toolchain, provisioned with rustup in the worker state directory when needed.

Successful recovery recipes are recorded in `reviewer.records` under `recoveryLesson` only after candidate validation and a confirmed publication. Later attempts may reuse these verified action names as context. Failed attempts and plans do not become successful lessons, and learned records cannot execute arbitrary commands or rewrite Reviewer itself.

This does not unpause PRs, change publishing mode, bypass validation, exceed push limits, replay unknown writes, or grant missing credentials. Verified authorization failures and protected changes still need the owner's decision.

Missing pytest is installed before test validation, and existing prepared candidates are revalidated automatically. The managed test environment retains packages from the selected Python without installing into it. Installation failures back off and retry; a successful install never substitutes for a passing test run.

For LMCache on macOS, each disposable test checkout installs the unchanged base build/common/test requirements into the private test Python and builds its own CPU native extension with one build job. The native import must resolve inside that checkout. Existing deployment `SSL_CERT_FILE` is passed to pip as a verified CA bundle. Missing-native skips remain unverified, not successful tests.

## Outages and recovery

![Automatic MongoDB outage recovery: detect, isolate, retry, reload and resume](docs/images/recovery.svg)

- MongoDB services launched through **`npm start`** keep a supervisor alive. A failed or unconfirmed state write ends the isolated service child and its tool subprocesses; reconnection backs off from 2 to 60 seconds. Once MongoDB returns, a fresh child reloads durable state before resuming eligible work.
- The **hosted administrator gateway** has its own reconnect controller. A live gateway `/health` means the gateway is running; database readiness is shown after sign-in.
- A pending command can wait through an outage. An interrupted command or unconfirmed GitHub write needs reconciliation, not an unconditional retry. Recovery preserves publication receipts and uncertain CI retry intents.
- Neither administrator mode nor recovery removes the worker's need for valid GitHub/model credentials and an available execution host.

## Configuration, updates, and verification

Configuration export uses format version 2 and preserves automation switches, publishing mode, provider/model, preferences, project policies, identity mappings, watched CI, Jira targets, Review Day settings and retention policies. Imports still accept version 1. Select entries in the preview before applying; selected automation switches take effect. Host runtime settings, credentials and CLI adapter environments are not exported.

`config.json` supplies host runtime settings and bootstrap defaults. MongoDB deployments migrate legacy default-relative settings once, then store a complete shared settings snapshot; restarting with different local defaults cannot reset publishing or automation choices. Shared repository policies are seeded once as well. SQLite retains local default behavior. `connections.env` holds host-specific secrets; protect it with mode `600`. Restart after changing file-based runtime/connection configuration. Keep worker and administrator state directories and ports separate when co-hosted.

For updates, preserve state and secrets, install the chosen revision, run `npm ci`, and restart the existing role's launcher. Use `npm start` for the worker/local administrator and `npm run start:cloud` for the hosted gateway. Never start a second worker against production MongoDB to test a release. From a clean checkout, `node version.mjs` creates the verified deployment stamp; copied releases can use `node version.mjs /path/to/deployment` before restart.

```sh
npm test
# Optional integration checks; use disposable databases only:
REVIEWER_TEST_MONGOD=/path/to/mongod npm run test:mongodb
REVIEWER_TEST_CHROME=/path/to/chrome npm run test:browser
REVIEWER_TEST_CHROME=/path/to/chrome npm run test:cloud:browser
```

Development: [Developer guide](docs/developer-guide/README.md) · [Design documents](docs/design/README.md).

More: [Detailed user guide](docs/user-guide.md) · [Cloud deployment](docs/cloud-admin.md) · [Architecture audit](docs/reviewer-audit.md) · [Image sources and reproduction](docs/images/README.md)

### PR details and selected CI follow-up

Every PR list provides details with paginated, PR-specific activity and current-head failing CI. Required CI remains in the default follow-up scope. Select additional failed checks and save the scope to follow those jobs on later commits of that PR, or select checks for a one-time AI repair request. Actions are revalidated against the current commit and CI run before execution. A rerun or code fix still requires evidence and the existing permissions and validation gates. Other authors' branches are never modified by this control; independently reproduced base failures may receive a separate fix PR in the configured writable fork.

My PRs also provides **Review now**. Its findings stay private in Reviewer, without approving your own PR or posting review comments. Administrator pages read the shared history from MongoDB and send operational requests through MongoDB to the worker. They require no GitHub or model CLI installation. Activity already removed by older versions cannot be recovered; new PR activity is retained independently from the recent global feed.

### App connections

Open **Connections & settings → App connections** to check the worker’s tools. **Install on worker** installs the official Codex, Claude Code, Doubao or WorkBuddy Code npm package in the worker’s own state directory. It requires npm on the worker. GitHub CLI can also be installed from this page when the worker has Homebrew. Supported CLIs automatically report sign-in status, and the guide offers a manual recheck. On a local macOS worker, open a terminal sign-in session directly from the guide. The administrator reads the worker’s status and queues installation through MongoDB.

UI copy is maintained in `public/locale-en.js` and `public/locale-zh.js`. Use a shared message key when adding an interface label, and add its value in both languages. Historical status messages still use the compatibility translation table.

### Choosing a review agent

In **Connections & settings**, choose Codex, Claude Code, Doubao via Volcano Ark, or WorkBuddy Code as the provider for PR reviews and repair suggestions. Claude Code and WorkBuddy use their configured model and run without built-in tools or configured MCP servers for review. Install and authenticate the respective CLI on the worker. Doubao uses the existing Ark connection for structured review and Doubao CLI for interactive tasks.

### AI tasks through the worker

Open **AI tasks**, choose Codex, Claude Code, Doubao CLI, WorkBuddy Code, or a configured agent, to submit instructions for actual execution on the worker. The administrator only writes tasks and cancellation requests to MongoDB and reads progress and results from MongoDB. The worker atomically claims each task and runs the selected, logged-in AI CLI with command execution, filesystem write access and networking under the worker's Unix account. This uses a dedicated execution runner; ordinary PR reviews retain their existing read-only model runner.

The latest 20 tasks and results are shared across administrator devices and survive restarts. A task can use a specified absolute directory on the worker, or a separate workspace by default. The page shows command evidence, output, exit code, and final summary. Recent completed tasks can be included as context. Set a timeout of 1–1440 minutes (default 60) and cancel queued or running tasks from the page.

Tasks use a separate serial queue so long-running work does not block PR administrator operations. Stable request IDs prevent duplicate submissions. Worker interruption marks a task interrupted instead of replaying commands. Each task has its own IPC-linked process group, so worker loss, cancellation or timeout stops that task's agent and foreground tools without signalling unrelated Reviewer processes. Completed task workspaces remain on the worker; limiting history does not delete user-created files.

Tools and login credentials belong only on the worker. Availability means the executable exists, not that authentication has been verified. The runner never silently switches agents. Codex uses the Reviewer model by default; other tools use their own model defaults. Model overrides are optional. Claude Code uses its non-interactive stream-JSON interface; Doubao CLI uses `doubao -p`. Tool evidence depends on what each CLI reports; plain-text adapters show stdout and the process exit code. The PR review provider remains independent.

Workers discover `codex`, `claude`, `doubao`, and `codebuddy` on their service PATH. Override executable locations with `REVIEWER_CODEX_BIN`, `REVIEWER_CLAUDE_BIN`, `REVIEWER_DOUBAO_BIN`, or `REVIEWER_WORKBUDDY_BIN`. Add other tools with a worker-only `REVIEWER_TASK_AGENTS` JSON object, for example:

```json
{"other":{"label":"Other agent","bin":"/absolute/path/to/agent","format":"text","args":["-p","{prompt}"]}}
```

Arguments are passed directly without a shell. `{prompt}`, `{workspace}`, and `{model}` placeholders are supported; without `{prompt}`, the instruction is sent on stdin. Custom model overrides require a `{model}` argument. Configure unattended execution according to that tool's documented permissions. Restart the worker after changing its environment. Administrator nodes never probe or run these executables. Existing task history and queued Codex tasks remain compatible.

### Good second CI sub-issues

In **Failed CI**, click **Create good second sub-issue** to publish the failure evidence and attach the issue to its parent. LMCache defaults to [the good second issue umbrella #5751](https://github.com/LMCache/LMCache/issues/5751). Use **Configure good second parent** for other repositories or a different parent. Only the worker uses GitHub credentials; administrator clicks travel through MongoDB. Private CI groups are excluded. If linking fails after creation, retry links the existing issue without creating another.

### Bounded database storage

**Data management** is available from the sidebar and the **Manage data** button on every page. It shows whole-cluster Atlas data plus index usage against a conservative 500 MB budget. If cluster-wide metrics are unavailable, the page explicitly labels database-only statistics. Usage is sampled in the background every minute; new growth is restricted at 95%, while cleanup remains available. [MongoDB documents the cluster-wide `atlasSize` measurement](https://www.mongodb.com/docs/atlas/free-tier-commands/).

All record types, including future unknown buckets, have entry limits. Ordinary caches default to 500 entries / 30 days. Global activity keeps at most 150 entries / 14 days. PR activity keeps 100 entries per PR, 3000 total, for 30 days. Tasks keep 20 entries. Configuration and deduplication barriers use finite entry caps and manual deletion; active operations are never silently evicted. The record store also enforces 96 bucket types, 10000 total records, a 64 MiB data budget and 512 KiB per value. Oversized keys and task outputs are bounded too. Normal administrator command history keeps 100 terminal entries, with bounded pending queues and expiry; instances keep at most 100 entries and expire after two days offline.

Each data type can be paged and selected for manual deletion; record entry limits and TTL can be edited. TTL uses storage metadata rather than a PR's old activity timestamp, and the worker applies expiration consistently to MongoDB and SQLite. Deleting PR data creates a bounded pause marker so rediscovery cannot silently resume it. Deleting configuration pauses automatic PR follow-up. Running commands must be cancelled or completed before their records can be deleted. These operations only clean database records, not worker files.

Repeated transient GitHub errors are coalesced for 30 minutes per error/PR, with a count and last occurrence. Upgrade cleanup also merges already accumulated duplicates. This keeps outage noise from replacing useful activity.


### Self-improvement and releases

Open **Self-improvement** to submit workspace feedback, run an assessment, or inspect reports and troubleshooting attempts. Scheduled checks run daily by default. Each report includes paired English and Chinese checks, findings, and sources. Feedback receives a tracking ID and shows its associated plan or publication. **Connections & settings** controls the interval and publication mode. Small verified documentation, CSS, and PR-filter suggestion ranking fixes can land directly on main. Other supported code changes flow through a draft PR with validation. Plans with unresolved product decisions wait for an explicit selection on the page. Reviewer checks its open proposals, updates clean patches to the latest base, and follows maintainer feedback and failing checks. Incident diagnoses and automated check results share the same timeline.

**Update log** refreshes the recent commits on GitHub main and highlights the running revision. Managed macOS instances can start an update immediately or select a recent main commit. The installer stages and tests the exact revision, switches after active work finishes, and restores the previous release after a failed health check. Automatic installation keeps its own countdown preference. Containerized administrators use their external deployment mechanism.

**Activity** shows service-owned periodic jobs with their last start and finish, next planned check, status, and latest result. The administrator also displays the shared worker’s last reported schedule.
