---
name: reviewer-diagnose-pr
description: Trace why a tracked PR stopped progressing, including CI, inline review feedback, or blocked local validation.
---

Compare the worker and administrator snapshots with the current GitHub head. Read per-PR activity and unresolved inline comments before attributing a stop to CI. Compare CI on the exact head and target branch and check whether an automatic retry already ran.

Separate a scheduled retry from a durable hold. Recover missing dependencies and missing code context before treating the task as manual. When proposing a patch, validate the candidate and protect unrelated work. Respect the authorization for pushing, retrying or replying. Check the conversation before replying and wait for new evidence after a reply.
