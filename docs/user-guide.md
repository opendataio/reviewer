# Detailed user guide

Reviewer is a local workspace for GitHub pull requests. It tracks requests for your review, drafts or publishes feedback, and follows the PRs you author. Choose the repositories, model, and level of automation for your own account.

[English overview](../README.md) · [中文总览](../README.zh-CN.md)

## Quick start

Install Node.js 24+, Git, and the GitHub CLI. Run `gh auth login` for the account Reviewer should use. To generate reviews with Codex, install the Codex CLI and run `codex login`.

```sh
git clone https://github.com/opendataio/reviewer.git
cd reviewer
npm run setup
npm start
```

Open [Reviewer](http://127.0.0.1:4317/). Add a repository in **Projects**, then enable GitHub and Slack triggers in **Connections & settings**. The initial installation uses draft mode and keeps background scanning and author maintenance off. Use **Connections & settings** to choose a model, reasoning effort, and publishing mode.

Local SQLite mode runs without installing npm dependencies. Run `npm test` for a local smoke test.

See the [product and architecture audit](reviewer-audit.md) for the redesign plan and browser test instructions.

For a hosted administrator console with browser sign-in, encrypted MongoDB configuration, and computer/phone access, see [Cloud administrator deployment](cloud-admin.md). The cloud entry point is separate from local startup and never runs the execution service.

**Assigned to me** tracks open pull requests assigned to your GitHub account in review-enabled projects. The table shows merge and close recommendations with their evidence. **Review now** requests priority review without using the daily quota. Merge and close decisions stay with you on GitHub.

The PR lists accept filters such as `is:open ci:failed -is:draft` and `assignee:@me label:"needs review"`. Separate conditions with spaces to require all of them. The filter applies to the currently selected list and the metadata already available to that view.

**Failed CI** groups failed required checks on tracked PRs by repository, check, test or step, and failure signature. Reviewer alerts in automatic publishing mode are deduplicated per check run and commit. The board distinguishes infrastructure symptoms, reproducible error signatures, and unconfirmed causes. Shared signatures alone do not prove the current PR introduced the failure.

Set `repositoryPolicies[repo].ciTriage.fixHeadRepo` to a fork owned by the authenticated GitHub user to enable verified repair PRs. The repair must reproduce on the current target branch and pass after the patch. Configure the Jira site, project, and issue type in **Failed CI**. The Codex automation creates queued Jira issues using its connected Atlassian account.

**Review Day** uses a single explicit start and end date and an IANA time zone. Select the dates and times in 24-hour format. GitHub discovery, tracked PR refresh, manual imports, and Slack PR intake and acknowledgements operate only during this window. Existing rows and reports remain visible after it ends. Configure the instructions wiki, destination page, repository, and display name to queue an automatic end-of-window report or request one manually. A manual report during the window covers the elapsed part. The local service queues the task, and the Codex automation collects evidence and publishes using its connected accounts.

## Local configuration

`npm run setup` creates a local `config.json` from `config.example.json` and preserves any existing configuration. The default state directory is `.reviewer` in the checkout. To use another directory, pass the same path to setup and startup, for example `npm run setup -- "$PWD/../reviewer-data"` and `npm start -- "$PWD/../reviewer-data"`.

| Setting | Purpose |
| --- | --- |
| `REVIEWER_STATE` | State directory when a positional directory is omitted |
| `REVIEWER_CONFIG` | Path to a configuration file outside the default state directory |
| `runtime` | Port, quota time zone, UI title, model catalog path, model API endpoint, Python path, and polling intervals |
| `runtime.reviewDay` | GitHub discovery window in days, maximum changed lines for small PRs, and tracked PR refresh interval in milliseconds |
| `defaults` | Initial repositories, review model, quota, concurrency, publishing mode, and UI preferences |
| `models` | Additional selectable models and supported reasoning efforts |
| `profile` | Initial review profile for a new database |
| `repositoryPolicies` | Per-repository CI labels, full build requirements, and author validation rules |
| `slackAccounts` | Slack workspaces, target members, and connector references for a local Slack bridge |

Set `repositoryPolicies.<owner/repo>.validation.pytestSetupScript` to a repository-relative Python setup script when tests need generated files. Reviewer runs the script with the configured validation Python in a disposable checkout. The script must be unchanged against the target branch. A non-passing local run can be compared with the same tests on the target branch. GitHub branch updates still require the candidate to pass the applicable local checks.

Keep credentials in a local `connections.env` with file permissions `600`. UI settings take effect immediately and are stored in the selected backend (SQLite by default, or MongoDB). They override the defaults in the file. Restart the service after editing the file. The selected language, theme, page, filters, and search terms are saved too.

Set `runtime.codexCatalogPath` or `models` to populate the Codex model picker. A new installation uses the Codex CLI default. Set `REVIEWER_CODEX_BIN` to use a specific Codex executable. Use lowercase `owner/repo` keys under `repositoryPolicies`. The optional `focusedPathPattern` applies when every changed path matches. It focuses feedback on concrete regressions and cross-component effects. Use `reviewSizeExcludePattern` to exclude repository-relative paths from the automatic review line limit. For LMCache, `^lmcache/v1/platform/devices/[^/]+/.+$` matches files inside individual device directories. Shared files and renames across the exclusion boundary count toward the limit. Reviewer still includes device changes in the review, subject to its normal diff context limits.

### Optional MongoDB Atlas storage

SQLite is the default. To use an Atlas Free (M0) cluster, install the MongoDB driver with `npm ci` in the deployed checkout, then add these settings to the state directory's `connections.env`:

```dotenv
REVIEWER_STORAGE=mongodb
REVIEWER_MONGODB_URI="mongodb+srv://<database-user>:<password>@<cluster-host>/?retryWrites=true&w=majority"
```

Use the connection string from Atlas and percent-encode special characters in its credentials. Give the database user `readWrite` access to `reviewer`, and allow the Reviewer's host IP in Atlas. Keep the file private (mode `600`). Restart Reviewer and check that `/health` reports `"storage":"mongodb"`.

Reviewer uses `reviewer.records`. It ensures a unique `(bucket, id)` index and a `(bucket, sequence descending)` index. MongoDB holds the durable records and Reviewer loads them into an in-memory view at startup. Use one execution service per database. Startup requires a reachable MongoDB deployment. If a write cannot be confirmed, the execution service stops serving stale state. When started through `npm start`, its supervisor retries with backoff and reloads MongoDB state automatically.

Changing storage selects a separate set of records. Existing SQLite data is not imported. An empty MongoDB collection starts with the usual defaults and any initial profile from `config.json`. To reopen the local database, set `REVIEWER_STORAGE=sqlite` and restart. Credentials, runtime configuration, logs, and local validation workspaces stay on the host.

To test the MongoDB backend, run `REVIEWER_TEST_MONGOD=/path/to/mongod npm run test:mongodb`. The test uses a temporary loopback replica set.

### Use an administrator workspace on another computer

Keep the machine that discovers PRs and runs reviews in the default `REVIEWER_MODE=reviewer`. On the administrator computer, run setup with a separate local state directory and configure the same MongoDB cluster in its `connections.env`:

```dotenv
REVIEWER_MODE=admin
REVIEWER_STORAGE=mongodb
REVIEWER_MONGODB_URI="mongodb+srv://<database-user>:<password>@<cluster-host>/?retryWrites=true&w=majority"
```

Start Reviewer normally. The header shows **Administrator mode** and whether the execution service is online. The administrator only reads shared state in the background. It sends explicit requests through MongoDB for adding a PR, requesting a review, editing drafts or profile rules, recording feedback, changing settings, and pausing individual PRs. Explicit review requests follow the configured publishing mode: automatic mode publishes the result, while draft mode keeps it for review. Automatic publishing still requires scanning and automatic reviews to be enabled. Use **Pause all automatic tracking** to stop intake, reviews, and follow-up on the execution service without changing its other settings. Review requests placed while tracking is paused wait in the queue until it resumes.

The execution service picks up settings and pause requests independently of slower review requests, typically within a second. Requests submitted while it is offline remain pending. An interrupted request is not replayed automatically. Both computers need access to the same database. Only the execution service needs GitHub and model credentials. Reviewer stores requests in `reviewer.admin_commands` and execution status in `reviewer.runtime`.

Both modes report their service presence to `reviewer.instances` every five seconds. **Deployments** shows registered and online machines and instances, each instance's role, last heartbeat, start time, and release. After 20 seconds without a heartbeat an instance is marked offline. Offline records older than 48 hours are pruned when the registry is read; selected offline records can also be cleaned up. Services must run this version or later and connect to the same MongoDB deployment to appear together.

### Share settings with a teammate

Open **Connections & Settings → Share configuration → Export configuration**. Select the settings, named projects with their review and CI label rules, and individual profile rules to share. Choose **Download selected configuration** to save the JSON file. Your teammate can choose **Import configuration**, preview the file, and select items before confirming. The import leaves unselected items and other projects in place and adds profile rules without duplicates. An unavailable model or reasoning level leaves the recipient's model selection in place.

Each teammate connects their own accounts and enables any automation they want. The file excludes credentials, identity mappings, PR history, personal Review Day and Jira destinations, machine-specific runtime settings, and automation permissions. Profile rules and VIP names are visible in the file, so review it before sharing.

### Back up settings to a private GitHub repository

In **Connections & Settings → Share configuration**, choose **Back up to GitHub**, select what to include, and confirm. Reviewer uses the GitHub CLI account and creates a private `reviewer_cfg` repository under that account on the first backup if needed. Set **Private GitHub backup repository** to an `owner/repo` name or a GitHub repository URL to use a different destination. A custom destination owned by someone else must already exist and grant your account access. Reviewer requires private visibility.

Each backup saves `reviewer-settings.json` on the default branch. Saving a different selection replaces the current file and GitHub retains the previous commits. **Restore from GitHub** opens the backup in the same selective import preview as a local file. The backup contains the same portable settings as a JSON export.

## PR queue

- A direct GitHub mention in a PR body or comment can add it to the queue. Tracked PRs are updated when authors reply, push changes, or request another review. Use **Add a PR** to add one by URL or `owner/repo#123`. With a single project selected, a PR number is enough.
- **Projects** controls per-repository review, author follow-up, and activity windows. Use `*` in the repository scope to discover triggers across repositories visible to the signed-in account. The ignore list applies to PR authors and identified trigger senders. VIP requests start automatic review without using quota. A verified GitHub mention that names only you can use the daily quota even when the sender is not a VIP. Eligible mentions are reviewed in the order received. When the quota is exhausted, remaining GitHub requests enter Needs manual review and wait for **Review now**, including after the next quota reset. Ordinary Slack mentions still require manual approval.
- **Automatic review queue** shows queued reviews that can run once the worker is enabled and has a free slot. **In progress** shows active review and publishing jobs. **Waiting to retry** shows failed review attempts and their earliest retry times. Those rows do not take a place in today's automatic queue while they wait. **Waiting for daily quota** shows reviews outside the current quota. The buttons count the selected project's PRs, and quota and worker slots are shared across projects. The daily limit resets in the configured time zone. A verified GitHub or Slack request from a VIP, a reply from an author on a tracked PR, and a manual **Review now · No quota charge** request receive priority without using the daily quota.
- `runtime.groupMentionReviewDays` sets the lookback for collecting non-VIP group mentions, with a default of seven days. These mentions go to **Needs manual review**. A later direct GitHub mention can start automatic review under the usual limits. An additional group mention preserves an existing review trigger.
- The default automatic review limit is 500 lines, counted as additions plus deletions. Larger PRs remain visible. VIP requests and manual review can bypass the line limit. A fresh VIP request also bypasses group-mention deferral and can reactivate an older PR. Approval still requires sufficient evidence and the current head. Partial diffs are labeled in the workspace. Enabling private repositories sends the required private diff and context to the selected model.
- The workspace can pause reviews globally or per PR. Draft mode lets you edit inline feedback and the overall review before publishing. Automatic publishing applies to new eligible triggers after it is authorized. A new commit invalidates a draft for the old commit.
- Automatic publishing sends actionable feedback in English and can approve a fully reviewed PR when the evidence supports it. Merge conflicts and failed required checks block automatic approval. If there is nothing useful to publish and approval is uncertain, Reviewer saves the outcome without posting.
- **Reviewed PRs** shows review outcomes and comment links. You can filter published comments, reorder rows, remove entries, or restore them under **Removed**.
- Click a data column heading in the PR queue, reviewed history, approval summaries, or My PRs to sort. Click again to reverse the order. Reviewer saves the sort per view. In reviewed history, restore your custom order to move rows manually.
- In **Reviewed PRs**, open **Find Reviewer comments**. Enter a PR number or paste a GitHub comment or review link. Open a reviewed PR to see its published Reviewer comments. Expand a comment to revise the original GitHub post in place and record guidance for future reviews. Use Save guidance only for learning without a GitHub edit. Reviewer verifies authorship and checks whether the GitHub comment changed before editing.

Reviewer identifies its GitHub posts using hidden markers, review metadata, and available local publication receipts. Required CI and Review Day reminders are identified the same way. It can resolve a thread started by Reviewer or by the connected account when the current diff shows that all concerns in the thread were addressed. Automatic mode also checks tracked PRs that have already been reviewed or approved. Draft mode displays suggested resolutions for confirmation.

Automatic mode can approve a GitHub Actions run when an approved current commit has a matching CI option checked in the PR description and GitHub still requires fork approval. Queued and running jobs stay in their existing runs. Changes to workflow definitions, local actions, or GitHub CI scripts require approval in GitHub. Both background actions respect review scope and pause settings.

Use **Review profile** to edit rules and accept or reject suggestions. For historical learning, paste a GitHub comment or review link under **Your review examples** and select **I wrote this**. Reviewer skips unconfirmed comments and edited samples until you confirm them. Feedback such as **Tone fits** or **Save correction** helps tune the profile. Use **Approval brief** to read the PR background, changes, and validation in English and Chinese. Summaries distinguish author-reported testing from GitHub check evidence.

## Review Day

During the window, use **Import PRs** to collect open PRs created in the last 14 days with up to 100 changed lines, plus approved and unmerged PRs of any age. Change the defaults in `runtime.reviewDay`. Automatic discovery qualifies new rows through their creation or binding approval in the window. Reviewer also refreshes PRs already on the board during the window.

Draft PRs are excluded from GitHub and Slack intake. A tracked PR is hidden while it is a draft and can reappear after it is marked ready for review.

**Review status** shows reviewers active in the past seven days and links to each reviewer's latest comment. An approval or other submitted review without a comment uses the review timestamp instead. You can search the board by reviewer login.

Review Day uses the checks GitHub marks as required for each PR. Optional check failures do not affect the CI column, merge readiness, or author reminders. The board suggests auto-merge for approved PRs with pending required checks and no known review or merge blockers. Use **Auto-merge suggested** or `is:auto-merge-suggested` to find them. `is:auto-merge-enabled` finds PRs with auto-merge already enabled on GitHub. Both badges are informational.

**Cumulative trends** uses the same daily window as Slack intake and the selected project. Each series counts a PR once per window, starting in the hour of its first qualifying event. Approval counts require GitHub confirmation that the reviewer can push to the base repository. The personal approval line excludes approvals marked as automated by Reviewer. The Slack chart tracks each PR's first share in the window, first completed review after sharing, and merge after sharing. Submitted GitHub reviews and completed local reviews both count. Toggle any series and hover or use the arrow keys to read cumulative totals by hour.

Click a column header to sort and click it again to reverse the order. The default order prioritizes PRs closest to merging. Use **Remove** on a row or select multiple rows with the checkboxes. Use **Removed** to restore entries. **Queue for review · No quota charge** moves a PR into the review queue with manual priority. GitHub is where you merge the PR.

**Slack PR source** is off by default. Choose a configured workspace and channel, such as `pr-reviews`, turn on import, and save. A connected Slack bridge must supply the channel results to Reviewer. The page shows whether import is off, awaiting its first sync, or has synced, along with the last successful sync time. Look for `Slack: #pr-reviews` in the **Source** column. A PR found in Slack and on GitHub has both sources on the same row.

Eligible PRs shared in the configured review channel during the Review Day window can enter the priority review queue without a personal mention or a daily quota charge. This includes messages sent before Reviewer started or Slack import was enabled. The bridge acknowledges the message with 👀 before queueing. If configured to handle the remaining outbox actions, it replies in the original thread when the review finishes, then adds 💬. The Worker adds ✅ when the connected GitHub reviewer approves the current commit of a PR linked in the Slack message body. It reads the original message before writing the reaction. Forwarded attachments and thread replies do not provide links for that reaction. Confirmed conflicts and PRs above the automatic size limit get a short status reply. Existing repository settings, review limits, and publishing mode still apply.

Select **Requests without quota limit** in the review queue to see these requests and their outcomes while the PRs are still open. Review Day links admitted Slack requests directly to this view.

Slack channel intake uses the same explicit window as GitHub. Slack-only entries outside the selected window drop off the board. Entries also collected from GitHub stay under their GitHub source.

**Analyze CI scope** uses the current PR file list and repository policy to suggest a validation scope. Check how your repository's skip label affects smoke coverage. Configure `repositoryPolicies.<repo>.skip.smokePattern` and `smokeBlockPattern` to specify the lightweight and full-validation boundaries. Before asking an author about conflicts or CI, Reviewer checks the current head and status.

Under **Window and reports**, set the repository, display name, report instructions Wiki and Confluence destination. **Generate and publish report** starts a Worker job immediately. Enable automatic reporting and save before the window ends to let the Worker catch up after an outage. Saving a window that has already ended requires an explicit **Generate and publish report** action. The Worker checks the saved window at startup and on each scheduled run. If the window ended while the Worker was offline, the Worker queues the missing final report after recovery and uses the saved start and end times. Published reports are reused. A manual report generated during the window covers activity up to the request time. The job reads GitHub activity for the exact window, inserts a new section in duty-date order, and verifies the page before recording the Confluence version. History, errors, and the published link appear in the same panel. After resolving a reported error, select **Generate and publish report** again.

The Worker needs GitHub access and a signed-in Codex CLI with the Atlassian connection authorized to edit the destination. The administrator submits the same job to its Worker. To include Slack activity, configure `runtime.reviewDayReport.slackChannels` in the Worker's local configuration. Each channel entry needs `workspace`, `name`, `id`, the authorized Slack connection's `linkId` and that account's Slack `userId`. Optional `excludePrefixes` lists message prefixes for known digests or broadcasts. The Worker reads only these channels for this report and counts thread replies separately from reactions. The report marks Slack coverage as unavailable if no channels are configured.

## Slack connections

The regular review queue accepts GitHub PR links sent in one-to-one Slack direct messages. In a named channel or group DM, the message must explicitly mention your connected Slack account. The connected bridge searches group DMs separately from one-to-one DMs. A request from a mapped VIP gets priority and does not use daily quota, even when the sender is not the PR author. Direct messages and individual channel mentions from other people appear in Needs manual review. A Slack message must contain a PR link. The queue shows whether the request came from a direct message or a channel and shows the workspace. This works independently of Review Day. Under **VIP members**, enter one GitHub login, Slack member ID, workspace-qualified Slack ID, or Slack display name per line. Entries can be mixed. Reviewer matches display names exactly, ignoring case; a name shared by multiple observed Slack accounts needs an ID. Under **People & identities**, you can link a GitHub login to Slack IDs or names. A confirmed ID mapping takes precedence over matching a display name. The connected bridge must search direct messages for the configured account. Ordinary project scope and pause settings apply.

Reviewer can receive events through [Slack Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode/). Install a Slack app in the workspace and use an app-level token with `connections:write`. Subscribe to the message events and grant the history scopes for channels you want to receive. Bot direct-message events cover messages sent to the bot. Personal DMs require a user-authorized subscription.

Set these in the local `connections.env` as needed.

```dotenv
SLACK_APP_TOKEN=
SLACK_USER_IDS=
SLACK_GITHUB_MAP=
```

Use a comma-separated list for `SLACK_USER_IDS`. For `SLACK_GITHUB_MAP`, use entries such as `U012345=github-login,U678901=another-login`. A Slack review request needs a direct mention and a GitHub PR link within the configured repository scope. Messages without links can appear in **Activity**. Feedback is published on GitHub.

For Worker-owned channel intake, add a `reviewChannel` object with the Slack channel `id` and `name` to the target workspace’s `slackAccounts` entry. Put a Slack user OAuth token with `search:read` in the Worker's private `connections.env` as `SLACK_SEARCH_TOKEN`, then restart that Worker. The token must authenticate as the configured recipient in that workspace. Approval reactions also need `reactions:read` to verify the exact message and `reactions:write` to react. The **Slack channel intake** job runs every two minutes by default. It accepts exact personal mentions in the configured channel, checks eligible PRs through the normal intake policy, and captures PR links for the configured Review Day window. Its search is limited to that channel, with up to 24 hours of mention lookback on startup and a 30-minute overlap on later runs for search indexing delay. The job is visible and configurable under **Connections and settings → Periodic jobs**. It needs no Codex schedule.

To have Reviewer call the locally installed Codex Slack plugin, set `runtime.slackCodex` with the authorized workspace `linkId` and an available Codex CLI `model`. Set the optional absolute `binary` path if the service cannot find Codex on its PATH. Keep the matching `slackAccounts` entry and its `reviewChannel`. The Worker starts **Slack intake via Codex** every 15 minutes by default. Channel requests use the regular queue and Review Day rules. The connection page shows the count of new incoming one-to-one DMs from the last successful query. DM text stays out of Reviewer storage. GitHub retains its own sync interval.

A local Codex task with an existing Slack connection can also read `slackAccounts` with `node slack-connected-import.mjs --accounts` and forward matching mentions to the local app. For Review Day, use `--review-day-config` to read the channel and last checkpoint, then pass results through stdin to `--review-day`. Deduplicate by PR URL and Slack message timestamp. The Worker sends 👀 for imported shares and ✅ for an approval it verified on the current PR commit. Each reaction is recorded against the original Slack message. Set `REVIEWER_STATE` or `REVIEWER_CONFIG` when running the optional import script.

Use **People & identities** to associate multiple GitHub or Slack IDs with one person. Slack IDs can be qualified as `workspace:member`. A `SLACK_BOT_TOKEN` with `users:read` lets Reviewer read profile links. With `users:read.email`, an unambiguous public GitHub email match can be applied automatically. When Slack is connected through Codex, **Refresh Slack profiles** on People & identities reads names for up to ten observed contacts per request and suggests exact matches to known GitHub handles for confirmation. One-sided profile links are shown for confirmation. Manual mappings take precedence.

## Other connections

### Doubao

Set `runtime.doubaoEndpoint` to the full Ark Chat Completions endpoint. Set `ARK_API_KEY` and `ARK_MODEL` in `connections.env`, then select Doubao in **Connections & settings**. [Ark OpenAI-compatible API](https://console.volcengine.com/ark/region%3Acn-beijing/docs/compatible-with-openai-sdk)

### WorkBuddy

Run `mcp.mjs` with Node.js as a custom MCP connector and give it `REVIEWER_CONFIG`. It exposes public PR queue, profile, and feedback tools.

## My PRs

Open a PR in **My PRs** to see the replies Reviewer posted on your behalf. Expand a reply to edit it in place on GitHub or save private guidance for future author replies.

**My PRs** tracks PRs you authored and shows reviewer feedback, failed CI, conflicts, how far a branch is behind, and suggested labels. Author maintenance starts in observe mode. You can pause maintenance for each PR. In automatic mode, conflicts take priority. The **Needs your attention** status explains work that needs a decision, including unresolved conflicts, ambiguous feedback, and CI that cannot be attributed confidently.

Candidate patches are prepared in an isolated local checkout. Publishing verifies the diff and each commit's DCO, targets a separate fork branch owned by the signed-in user, uses the original head SHA as a push lease, and sends a short English reply after the push is confirmed. Automatic maintenance allows up to four automatic pushes in a repair chain. It requires a passing `pre-commit run --all-files` and the repository's pytest environment for affected Python tests.

Configure labels and full builds in `repositoryPolicies`. Full build status uses the current commit and configured jobs. A skipped job does not count as passed. GitHub CI and local unit test results appear separately.

Reviewer reads the available GitHub Actions logs for failed jobs. Add a read-only Buildkite token in **Connections & settings** or as `BUILDKITE_API_TOKEN`. For macOS TLS proxies, Buildkite requests use both Node's default CAs and the system trust store. A Buildkite retry requires build write access.

Reviewer compares each failing check with runs on the target branch and other PRs. It retries a clear transient failure once per commit and check when the original job supports retry. It attempts a fix on the PR when the target branch passes and the failure points to the PR's changes. A shared failure can lead to a separate draft fix when the same failure reproduces on the target branch, the focused test passes with a small fix, and local checks pass. Conflict repair uses the current base and rechecks both branch heads before publishing. After a rebase, it verifies the new head and uses CI evidence from that head. Only required CI failures enter the repair workflow. Required checks that fail or remain pending are followed silently; Reviewer does not post CI-only reminders. Set **Automatic push limit per PR** in **Connections & settings**. It defaults to 10 successful automatic pushes per maintenance cycle for each of your PRs, including rebases. Automatic review-feedback repairs are limited to five files and 100 changed lines. Larger repairs and changes to GitHub workflows or actions are presented for review.

## Local service and mobile access

The workspace header and `/health` report the running deployment's Git commit and its commit time. **Update log** shows that version and up to 20 recent commits from the same source history, with links when the checkout has a GitHub origin. From the clean source checkout used for a release, run `node version.mjs /path/to/deployed/reviewer` after copying the release files and before restarting. For a service running directly from the checkout, run `node version.mjs` there. The command verifies the deployed runtime files against the checkout. Reviewer checks those fingerprints at startup and displays an unverified version if the stamp is absent or the files differ, including after a local self-repair.

On macOS, set `runtime.launchJob` to the service's LaunchAgent label if you want the app to reconnect or recover it through LaunchAgent. An optional external watchdog can check `/health`. The maintenance script supports candidate syntax checks and a smoke test, with rollback if deployment fails.

For private phone access with Tailscale Serve, configure `runtime.mobileServe` with the private HTTPS `origin`, authorized Tailscale `login`, and a separate loopback `port`. Point Serve at that proxy port. Both Reviewer listeners bind to loopback. Mobile write requests must come from the configured HTTPS origin. Keep the primary port local and use private Serve access.

Reviewer waits for another person to reply before posting another comment in the same PR conversation or inline thread. New commits, CI changes, bot messages, and activity in other inline threads do not reset that turn. Empty approvals and resolving addressed threads can still proceed. Existing publication receipts are preserved when recovering an interrupted publication.

Required CI failures and pending checks stay internal. Once the required checks pass, tracked CI-held reviews resume automatically on the same head, without another author message or daily quota charge. A final approval rechecks required CI; a regression returns to silent waiting. Older CI-only sent reviews are eligible for the same recovery.

Reviewer silently retries a failed GitHub Actions job or Buildkite job once per PR head and check when logs show a transient infrastructure failure, or the same job has a successful run on the same PR commit. Ordinary assertion failures without flaky evidence stay held. Retries revalidate the current head, open PR, automatic mode and pause settings, respect provider retry history, and persist an intent before requesting a rerun so uncertain responses are not repeated. CI results then use the normal silent resume flow; no author reminder is posted.

Tracked PR rows, review history, and PR details show required CI and auto-merge independently of the review outcome. Required CI uses GitHub required-check flags and is tied to the current head; unavailable or incomplete results remain unknown. An approval can therefore appear alongside a failed required check or enabled auto-merge.

Deployments separates online and offline instances. Offline records older than 48 hours are pruned when the shared registry is read. Selected cleanup works from an administrator even when the executor is offline, rechecks heartbeat freshness on the database server, and never stops a service or deletes an online instance.

MongoDB services started with `npm start` automatically reconnect with exponential backoff (2–60 seconds). A failed or unconfirmed state write ends the isolated executor child and its subprocesses; the supervisor reloads MongoDB state before starting work again. It never replays a failed write. Published-review receipts and uncertain CI retry intents are read back from the database for normal reconciliation. The administrator gateway retains its existing reconnect controller. The service launcher, state directory, ports, roles, and credentials stay unchanged during recovery.
