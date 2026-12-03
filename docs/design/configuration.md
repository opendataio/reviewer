# Configuration-driven behavior

Keep environment-dependent paths, time intervals, resource limits, providers and repository policy in their appropriate configuration layer. Keep existing defaults and saved values effective on upgrade. Host bootstrap and credentials belong to the instance. Workspace preferences and repository policies belong to the state store. Shared MongoDB settings take precedence over bootstrap defaults after initialization. SQLite uses its own local state.

When adding an operator-facing setting, define its default, valid range, precedence, persistence and behavior on older versions. Expose a control where operators work and extend configuration import/export when the value is portable. Keep credentials, runtime paths and host identity out of portable exports. Validate at the API and preserve old data during import and concurrent operations.

## Author validation downloads

Author jobs reuse Git objects from an earlier checkout for the same repository, including work on another PR, when available. The worker fetches the live branches and verifies their exact commit IDs as usual. Each candidate owns an independent Git object store and checkout. The source is an existing job directory and can be removed once its work is complete. Each tracked PR keeps at most one pointer to its last populated job. Missing local data falls back to GitHub. Set repository `validation.reuseGitObjects` to `false` to disable reuse.

On macOS, LMCache validation reuses already-installed dependencies when the requirements tree, interpreter and installed package versions match the last successful install in the isolated environment. It still builds and checks the native extension in each candidate and baseline checkout. Each environment holds one small receipt. Requirement changes, missing packages, or interrupted installations trigger a fresh dependency check. Set repository `validation.reusePythonDependencies` to `false` to run dependency installation on every validation.
