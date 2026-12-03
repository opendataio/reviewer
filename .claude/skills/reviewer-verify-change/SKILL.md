---
name: reviewer-verify-change
description: Choose and run Reviewer verification for UI, queue, storage, and release changes.
---

Read the relevant contract from [the design index](../../../docs/design/README.md) and take commands from [the developer guide](../../../docs/developer-guide/README.md).

Check the normal entry point, including older persisted rows and both roles when a change crosses the command queue. Use a separate port, state directory and disposable database. For UI work, cover the localized page and mobile layout. For retention and release work, exercise protected in-progress operations and partial failures. Report the exact checks run and any skipped integration coverage.
