---
name: reviewer-deploy
description: Verify, stage, deploy, or diagnose an update of a Reviewer worker or administrator.
---

Identify the exact machine, role, port, storage engine, launcher and current commit. Use the [developer guide](../../../docs/developer-guide/README.md) and [deployment guide](../../../docs/cloud-admin.md) for the selected instance.

Keep state and credentials separate from the release bundle. On a managed worker, stage and validate the selected main revision before draining active work. An administrator uses its own deployment mechanism. Confirm the expected commit, role, storage engine and health after the switch. Verify the previous version after a rollback.
