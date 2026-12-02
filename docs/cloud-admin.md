# Cloud administrator

Run one cloud administrator and keep the existing execution service connected to the same MongoDB cluster. Open the HTTPS URL on a computer or phone, sign in, and configure the connection in the browser. The administrator submits requests through MongoDB; GitHub, model calls, Git checkouts, reviews, and author maintenance run on the execution service.

This is a single-owner console with one deployment-configured administrator account. It is not a multi-user hosting service. It does not provision MongoDB or migrate SQLite data. The cloud server needs MongoDB access, but does not need GitHub or model credentials.

## Deploy with Docker Compose and HTTPS

Prerequisites: a Linux server with Docker Engine and the Compose plugin, a domain pointing to that server, and TCP ports 80 and 443 open for Caddy. UDP 443 is optional for HTTP/3. Use a MongoDB execution service running this version or later. Allow the cloud server's outbound IP in MongoDB Atlas, and give its database account access to `reviewer.records`, `reviewer.runtime`, `reviewer.instances`, and `reviewer.admin_commands` (Atlas `readWrite` on `reviewer` is sufficient).

From a checkout of the release you want to deploy:

```sh
# These one-time commands use the official Node image; no host Node installation is needed.
docker run --rm -it -v "$PWD:/app" -w /app node:24-bookworm-slim node cloud-init.mjs
mkdir -p data
```

The first command prompts for a password of at least 12 characters, without echoing it. It creates a salted scrypt password hash and a separate random encryption key in `cloud-secrets/`, with private permissions. It refuses to overwrite an existing directory. Keep the encryption key: replacing it will make saved MongoDB credentials unreadable. To display a verified release version, run `node version.mjs` from a clean checkout on a machine with Node 24+ and Git before building. This optional stamp is included in the image; an unstamped build displays an unverified version.

Create `cloud.env` with your domain and chosen login name:

```dotenv
REVIEWER_DOMAIN=reviewer.example.com
REVIEWER_ADMIN_USERNAME=admin
```

On a Linux Docker host, give the non-root container user access to the two mounted directories:

```sh
sudo chown -R 1000:1000 cloud-secrets data
sudo chmod 700 cloud-secrets data
sudo chmod 600 cloud-secrets/encryption-key cloud-secrets/password-hash
docker compose --env-file cloud.env -f compose.cloud.yml up -d --build
```

Caddy obtains and renews the HTTPS certificate. Visit `https://reviewer.example.com/admin/`, sign in, and paste the connection string from your execution service, for example:

```text
mongodb+srv://<user>:<percent-encoded-password>@<cluster-host>/?retryWrites=true&w=majority
```

Choose **Test and save connection**. Reviewer verifies that its administrator runtime can load the database before saving the connection. Failed replacements leave the previous connection in place. Choose **Open workspace** to manage Reviewer. Use **连接与登录 / Connection & sign-in** in the workspace to return to database settings or sign out. The login and configuration screens support English and Chinese.

If the execution service is offline, the administrator still displays shared records and queues supported requests. The execution service processes them when it returns. Do not start a second execution service against the same database.

## Use an existing reverse proxy

Build `Dockerfile.cloud`, mount a writable state directory at `/data`, and mount the secret files read-only. Set:

| Variable | Purpose |
| --- | --- |
| `REVIEWER_PUBLIC_ORIGIN` | Exact public HTTPS origin, with no trailing slash or path |
| `REVIEWER_ADMIN_USERNAME` | Administrator login name; defaults to `admin` |
| `REVIEWER_ADMIN_PASSWORD_HASH_FILE` | Path to the scrypt hash created by `cloud:init` |
| `REVIEWER_CLOUD_KEY_FILE` | Path to the separate base64 encryption key |
| `REVIEWER_STATE` | Persistent writable state directory; defaults to `.reviewer-cloud` outside Docker |
| `REVIEWER_CLOUD_HOST` | HTTP bind address; defaults to `0.0.0.0` for HTTPS deployments |
| `REVIEWER_CLOUD_PORT` | Internal HTTP port; defaults to `8080` |
| `REVIEWER_CLOUD_MONGODB_CA_FILE` | Optional server-managed PEM CA bundle for MongoDB TLS |

Terminate TLS at the proxy, preserve the original `Host` header, and send traffic to the internal HTTP port. Keep that port private. The gateway does not trust browser-supplied forwarding headers. The administrator child listens on an ephemeral loopback port and requires a separate random internal token; the browser never receives that token. Normal local Reviewer startup remains unchanged (`npm start`); start the cloud entry point with `npm run start:cloud`.

For local development only, `REVIEWER_PUBLIC_ORIGIN=http://127.0.0.1:8080` uses a loopback-only listener and a development cookie. Public HTTP origins are rejected. MongoDB must still use verified TLS. Standard `mongodb://` connections must include `tls=true`; `mongodb+srv://` enables TLS by default. Options that disable TLS verification or load arbitrary local certificate/key files from a pasted URI are rejected. A custom CA bundle can only be selected by the deployment operator through `REVIEWER_CLOUD_MONGODB_CA_FILE`.

With Node 24+ installed, a local preview can be started without changing your existing Reviewer service:

```sh
npm ci
npm run cloud:init
REVIEWER_PUBLIC_ORIGIN=http://127.0.0.1:8080 \
REVIEWER_ADMIN_PASSWORD_HASH_FILE="$PWD/cloud-secrets/password-hash" \
REVIEWER_CLOUD_KEY_FILE="$PWD/cloud-secrets/encryption-key" \
npm run start:cloud
```

## Credentials and recovery

- Browser sessions expire after eight hours and are lost when the gateway restarts. Cookies are HttpOnly, Secure on HTTPS, and SameSite=Strict. Login attempts are bounded and rate limited. Requests that change state require the configured origin; database changes and sign-out also require a session-specific CSRF token. Behind a proxy, login rate limiting applies to its connection address, so repeated failures can temporarily limit other clients too.
- MongoDB credentials are encrypted with AES-256-GCM in `/data/cloud-mongodb.enc.json`. The encryption key stays in the separately mounted secret directory. No API returns the saved URI, password, or query string. Do not mount your home directory, SSH keys, GitHub credentials, or execution workspace into the cloud container.
- Back up the encrypted configuration and preserve the matching encryption key separately. The key protects backups from disclosure; it cannot protect credentials from an administrator who controls the running server. Keep the state volume and secrets out of the image and source repository. The supplied `.dockerignore` excludes the documented state and secret paths.
- Database outages are retried with backoff. You can also sign in and reconnect or replace the connection. A new connection must succeed before it replaces a saved one. A failed initial connection leaves the setup page available.
- To reset the login password, run `cloud:init` with a new secret directory, replace **only** the existing `password-hash` with the newly generated hash, restore its owner/permissions, and restart the admin container. Preserve the original `encryption-key`. Restarting invalidates every session. Change the username through deployment configuration and restart.
- `/health` is an unauthenticated liveness check for the gateway. It intentionally succeeds before MongoDB is configured; database readiness is visible only after sign-in. Check `docker compose --env-file cloud.env -f compose.cloud.yml ps` and container logs for startup problems. Connection errors shown in the UI are generic and do not include credentials.

## Validation

Run `npm run test:cloud` for gateway, login, session, CSRF, encrypted persistence and database replacement tests. Run `REVIEWER_TEST_CHROME=/path/to/chrome npm run test:cloud:browser` for the login and setup flows at desktop and phone widths. The optional real-MongoDB integration test uses `REVIEWER_TEST_CLOUD_MONGODB_URI` and `REVIEWER_TEST_CLOUD_MONGODB_CA_FILE`; use a disposable TLS-enabled MongoDB instance, never production data.

For a standalone test instance bound to loopback, pass its URI with `tls=true` and the PEM CA bundle that signed its server certificate. The certificate must cover the hostname or IP in that URI. The integration test starts a real administrator child, verifies its private-token boundary, queues a command without executing it, and reconnects using encrypted configuration after a restart. It removes its queued test command when finished.

With a compatible `mongod` on `PATH`, OpenSSL supporting `-addext`, Node 24+, and dependencies installed with `npm ci`, run from the repository root. Choose an unused test port:

```sh
(
  set -eu
  test_dir=$(mktemp -d)
  mongo_port=27018
  mkdir "$test_dir/db"
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 \
    -keyout "$test_dir/server.key" -out "$test_dir/ca.pem" \
    -subj /CN=localhost -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1'
  cat "$test_dir/server.key" "$test_dir/ca.pem" > "$test_dir/server.pem"
  mongod --dbpath "$test_dir/db" --bind_ip 127.0.0.1 --port "$mongo_port" \
    --tlsMode requireTLS --tlsCertificateKeyFile "$test_dir/server.pem" \
    --tlsCAFile "$test_dir/ca.pem" --tlsAllowConnectionsWithoutCertificates \
    --logpath "$test_dir/mongod.log" &
  mongo_pid=$!
  trap 'kill -TERM "$mongo_pid"; wait "$mongo_pid"; rm -rf "$test_dir"' EXIT
  REVIEWER_TEST_CLOUD_MONGODB_URI="mongodb://127.0.0.1:$mongo_port/?tls=true" \
  REVIEWER_TEST_CLOUD_MONGODB_CA_FILE="$test_dir/ca.pem" npm run test:cloud
)
```

If using MongoDB 8.0 in Docker, first check the container's kernel with `docker run --rm --entrypoint uname mongo:8.0 -r`. On Docker Desktop with Linux `7.0.12-linuxkit`, MongoDB 8.0.38 refuses to start because of the [MongoDB kernel compatibility issue](https://www.mongodb.com/docs/manual/release-notes/8.0/). Use a compatible test host, a native macOS MongoDB build, or a supported MongoDB/kernel combination; do not disable TLS or mistake a database startup failure for an application failure.


### Install on Android

Open the administrator HTTPS address in Chrome and sign in. In Chrome's menu, choose **Install app** or **Install and create shortcut** to add Reviewer to your home screen. The installed app opens the existing workspace and uses the same session and MongoDB connection. PR queue and deployment rows show as cards on narrow screens.
