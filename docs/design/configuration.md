# Configuration-driven behavior

Keep environment-dependent paths, time intervals, resource limits, providers and repository policy in their appropriate configuration layer. Keep existing defaults and saved values effective on upgrade. Host bootstrap and credentials belong to the instance. Workspace preferences and repository policies belong to the state store. Shared MongoDB settings take precedence over bootstrap defaults after initialization. SQLite uses its own local state.

When adding an operator-facing setting, define its default, valid range, precedence, persistence and behavior on older versions. Expose a control where operators work and extend configuration import/export when the value is portable. Keep credentials, runtime paths and host identity out of portable exports. Validate at the API and preserve old data during import and concurrent operations.
