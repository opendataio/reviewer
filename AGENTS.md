# Reviewer development guidance

## Ownership

This file is owned by the developers. Edit, create, delete, rename, replace, or append to an `AGENTS.md` file only when a developer explicitly requests that specific file change. A feature request, review comment, or request to record a finding does not authorize changing this policy. Record implementation decisions in the developer guide or the relevant design document.

## Start here

- Read the relevant [design documents](docs/design/README.md) before changing behavior. Update the design when changing its contract.
- Use the [developer guide](docs/developer-guide/README.md) for code paths, test commands, and release conventions.
- Load the relevant repository skill for change verification, PR diagnosis, or deployment.
- Keep policy configuration-driven, visible text localized, storage bounded, and periodic jobs observable.

## Local author validation

- For LMCache checkouts with the gRPC transport protos, run `python3 lmcache/v1/transport/grpc/_proto_gen/_generate.py` with `grpcio-tools` installed before test collection. Fresh candidate and base checkouts both lack generated runtime modules such as `p2p_service_pb2.py`. The generator can also update tracked type stubs, so run it in a disposable checkout.

- Use a canonical path for patch-validation fixtures. On macOS a temporary directory may have an alias such as `/var` for `/private/var`. Resolve the fixture root with `realpath` before testing the check that rejects symlinked edit targets.

- Install test dependencies in an isolated environment and set `runtime.pythonPath` in the local Reviewer configuration to the environment's executable directory. An existing `REVIEWER_PYTHON_PATH` environment variable overrides this setting. Restart the service after changing the local configuration and check `/health`.
- For LMCache distributed tests, importing `pytest` and `torch` is only a prerequisite. In the exact candidate checkout, install the build requirements listed in its `pyproject.toml` and verify that `lmcache.lmcache_native` imports from that checkout. On macOS, activate the validation environment and run `NO_GPU_EXT=1 MAX_JOBS=2 uv pip install --python "$VIRTUAL_ENV/bin/python3" -e . --no-deps --no-build-isolation` with the checkout's pinned Torch version and required runtime dependencies installed. Run the changed test files from that checkout and check the actual pass and skip counts before publishing.

- LMCache QStore tests can fail collection on both the candidate and its base if the validation environment lacks `requests`, which is listed in LMCache's `requirements/client.txt`. Install it in the Python environment selected by Reviewer and rerun the candidate validation. A matching import failure on both revisions does not verify the candidate.

## Browser verification

- Set `REVIEWER_TEST_CHROME` to an installed Chrome or Chromium executable before running `npm run test:browser`. On macOS with Google Chrome installed system-wide, use `REVIEWER_TEST_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:browser`.

## GitHub diff verification

- When comparing batched GraphQL pull request metadata with REST file lists, match GraphQL `baseRefOid` to REST `base.sha`. GraphQL `baseRef.target.oid` reports the current branch tip and can differ from both.

- Capture Git push porcelain stdout as well as stderr. GitHub's detailed ref rejection, including a missing OAuth `workflow` scope for upstream CI changes included by a rebase, can appear only in stdout. Check the fork ref after a failed push and retain an explicit lease for any retry.
