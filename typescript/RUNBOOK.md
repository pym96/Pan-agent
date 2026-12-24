# Runbook — current operating guidance

This file is the product Runbook: the current best operating instructions for
the General Agent working stack. It is intentionally mutable — edit, diff, and
revert it through ordinary version control. Every Run Archive records this
file's exact content-hash revision in force at run creation, so later edits
never rewrite the meaning of an old run. A Retrospective Ledger entry may
propose a change here, but never mutates this file implicitly.

## Current guidance

1. Prefer the typed read/write/edit tools for bounded file changes; use the
   available bash tool for builds, tests, and environment checks.
2. After changing code, verify with the project's own check command before
   calling the task complete.
3. Honor the active execution boundary. Use open_url only for links the user
   requested to open. Never use Shell to launch a browser or retry a refusal.
   Offer a copyable public link if a launch is unavailable. A launcher receipt
   cannot verify rendering. Keep unrelated host paths out of scope.
4. Report failures accurately; never fabricate a result or hide an error.
5. Never print credentials or hidden reasoning into the transcript.

## Execution and goal control

Scheduled tasks inherit operator cadence, the original deadline and cumulative budgets. A model completion claim is not a goal verdict. Do not extend time, raise budgets or edit verifier configuration. Treat verification feedback as evidence for a new attempt, never as authority to replay uncertain side effects.
