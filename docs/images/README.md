# Documentation images

[English README](../../README.md) · [中文 README](../../README.zh-CN.md)

All diagram labels and screenshot interfaces use English. Both README translations share the same images.

## Diagrams

These are original, editable SVG diagrams checked into this repository; no externally hosted image service is required.

- `architecture.svg`: browser, administrator, MongoDB and worker boundaries, external dependencies and local files.
- `command-flow.svg`: a supported review command's path through MongoDB and its receipt/status path back to the browser.
- `recovery.svg`: service-child isolation, bounded reconnect backoff and fresh-state recovery.

The diagrams describe current code in `server.mjs`, `admin-control.mjs`, `mongo-store-worker.mjs`, `cloud-admin.mjs`, `cloud-runtime.mjs`, `service-supervisor.mjs`, and `model.mjs`. Worker means `REVIEWER_MODE=reviewer`; administrator means `REVIEWER_MODE=admin`. A shared database must have only one execution worker.

## Screenshots

Screenshots render the real application assets with disposable, synthetic fixture data. They are illustrative UI captures, not evidence of a production deployment or a live MongoDB connection. The workspace fixture runs SQLite with background work disabled and substitutes a demo administrator snapshot in the browser. The login/setup fixture uses a temporary gateway and test runtime. No production PRs, accounts, MongoDB credentials or login secrets are captured.

| File | View |
| --- | --- |
| `workspace-desktop.png` | Assigned PRs on a desktop administrator workspace |
| `deployments-desktop.png` | Worker/admin roles and separate online/offline instance lists |
| `workspace-mobile.png` | Deployment instance cards at phone width |
| `admin-login.png` | Hosted administrator sign-in |
| `admin-database.png` | MongoDB connection setup after sign-in |

To regenerate from the repository root, install Node 24+, dependencies with `npm ci`, and a local Chrome or Chromium executable. Pass its absolute path:

```sh
REVIEWER_TEST_CHROME=/path/to/chrome node scripts/capture-doc-screenshots.mjs
REVIEWER_TEST_CHROME=/path/to/chrome node scripts/capture-cloud-doc-screenshots.mjs
```

Both scripts allocate temporary loopback ports and state, close their own processes and remove temporary state when done. They write the PNGs in this directory. On macOS, the usual Chrome path is `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`.
