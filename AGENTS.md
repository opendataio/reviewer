# Reviewer development guidance

## Local author validation

- Install test dependencies in an isolated environment and set `runtime.pythonPath` in the local Reviewer configuration to the environment's executable directory. An existing `REVIEWER_PYTHON_PATH` environment variable overrides this setting. Restart the service after changing the local configuration and check `/health`.
- For LMCache distributed tests, importing `pytest` and `torch` is only a prerequisite. In the exact candidate checkout, install the build requirements listed in its `pyproject.toml` and verify that `lmcache.lmcache_native` imports from that checkout. On macOS, the verified CPU build used `NO_GPU_EXT=1 MAX_JOBS=2 python -m pip install -e . --no-deps --no-build-isolation` with the checkout's pinned Torch version and the project's required runtime dependencies. Run the changed test files from that checkout and check the actual pass and skip counts before publishing.
