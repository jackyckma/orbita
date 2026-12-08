# Autopilot lessons

Structured process lessons (observation → signal → change). Learner / human
PRs may append here. Do not auto-merge learner branches.

| Date | Observation | Change |
|------|-------------|--------|
| 2026-12-08 | Checker escalated every in_review lease at ~7h (`FORCE_NEEDS_HUMAN`, "REVIEW has been failing") before REVIEW ran. `since` is the Maker lease (~23:00 UTC); the next Checker tick is ~06:00 UTC, already past `STALE_LOCK_HOURS` (4). Green docs PRs never got a merge. | First look inside 18h is `REVIEW`. Low-risk + CI green + zero unresolved threads (bot threads count) rebases if needed and merges. `FORCE_NEEDS_HUMAN` stays for high-risk work and for reviews that already failed to clear the lock. |
