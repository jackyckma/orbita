---
status: planned
maintained_by: ai-agents
created: 2026-10-02
purpose: First-class tickets with mandate hierarchy and server-enforced state machines (E-16).
related: docs/autopilot/roadmap.json (E-16)
---

# Lane — Tickets (E-16)

## Summary

Tickets are **not** notes: atomic claim, versioning, append-only events, deterministic list queries, and mandate → epic → task hierarchy. This lane owns `packages/lane-tickets/` only. Runtime implementation is behind `ORBITA_TICKETS_ENABLED` (default off).

## Hierarchy and `parent_id`

| kind | parent_id | Notes |
|------|-----------|--------|
| `mandate` | `null` | Standing responsibility; carries `charter` |
| `epic` | mandate uuid | Bounded goal; integrator approves (or charter auto-approve policy) |
| `task` | epic uuid (planned) or mandate uuid (exception) | Planned work under an epic; **exception** tasks skip the epic when the charter defines `exception_types` |
| `decision` | mandate, epic, or task uuid | Human decision requests |

Executors may create children only under parents in their mandate subtree (enforced at runtime).

### Exception tasks (`task_class=exception`)

Charter field **`exception_types`**: `{ type, description, auto_approve?, risk_tier_max?, max_open? }[]`. Exception tasks set `parent_id` to the **active mandate**, `exception_type` to a defined slug, and always `requires_review=true`. Server `hard_limits.max_open_exceptions` caps open exception tasks per mandate; per-type `max_open` is enforced separately. Initial status is `approved` when `auto_approve` (default true) and risk tier allows, else `proposed`.

## Mandate charter (`charter.schema.json`)

- **purpose**, **principles**, **guardrails** (allowed/forbidden risk tiers), **cadence**, **reporting**, **success_measures**, **review_date**, **assigned_principals**
- **`hard_limits`**: never adjustable by the executor. Each entry has **`enforcement`**: `server` (Orbita rejects), `environment` (capability absent), or `instruction` (policy text; checked after the fact). Default for ambiguous limits is **hard**.
- **`approval_policy`**: `epics` (`integrator` default | `auto_within_tier`) and `tasks` (`auto` default | `integrator`). Works with **`guardrails.max_auto_risk_tier`** for agent auto-approve on create (see `initialStatusOnCreate` in the pure engine).
- **`soft_constraints`**: **warn_threshold** only records **`soft_breach`**; **block_threshold** denies transitions with **`SOFT_BLOCK_THRESHOLD_EXCEEDED`** when observed ≥ threshold (constraints without `block_threshold` never block).
- **`exception_types`**: typed exception tasks (see above).
- **`shares_with`** (optional): cross-mandate **read-only** grants (E-17 tier 2). Each entry `{ mandate_id, report_types?, ticket_scope?, notes? }` names another mandate id allowed to read selected content from **this** mandate's subtree. At least one of `report_types` or `ticket_scope` must be present. `report_types` are note slugs in this mandate's project namespace; `ticket_scope` may filter `kinds` (`epic` \| `task` \| `decision`), optional `task_class`, `decision_class`, or `statuses`. Grants never imply write, approve, claim, or charter change on the sharer's mandate. Runtime enforcement lives in T-0116 (`ORBITA_AGENT_SCOPES_MODE`); until then, default subtree rules stay fail-closed across mandate boundaries.

Charter changes are audited; changing **hard_limits** or loosening hard → soft requires a human-approved principal.

## State machines

### Mandate

```
draft → active → paused → retired
```

| From | Verb (conceptual) | To |
|------|-------------------|-----|
| draft | activate | active | founder only |
| active | pause | paused | founder or integrator |
| paused | resume | active | founder or integrator |
| active / paused | retire | retired | founder or integrator |

Executors **never** activate, pause, resume, or retire a mandate (`ROLE_REQUIRED`). `ticket_progress` on a mandate may only set status `active`, `paused`, or `retired`.

### Epic

```
proposed → approved → active → done
                    ↘ cancelled (from proposed or approved)
```

| From | Verb | To | Actor |
|------|------|-----|-------|
| proposed | ticket_approve | approved | founder or integrator (integrator needs `precheckEpic` ok; founder may set `override_precheck` when precheck fails) |
| approved | ticket_progress | active | executor |
| active | ticket_complete | done | executor |
| proposed / approved / active | ticket_cancel | cancelled | founder or integrator (executors may not cancel approved/active epics) |

### Task and decision

```
proposed → approved → claimed → in_progress → in_review → done
          ↘ cancelled (proposed cancel: human)
Side: waiting_human, blocked (ticket_block), cancelled
```

| From | Verb | To | Notes |
|------|------|-----|-------|
| proposed | ticket_approve | approved | founder or integrator (decision: founder only) |
| approved | ticket_claim | claimed | atomic lease |
| claimed | ticket_progress | in_progress | lease holder |
| in_progress | ticket_progress | in_review | |
| in_review | ticket_complete | done | requires result_refs |
| * | ticket_block | blocked | sets blocked_on |
| approved+ | ticket_extend | (same) | renew lease |
| proposed | ticket_cancel | cancelled | founder or integrator |

Expired lease: runtime returns ticket to **approved** with an event (documented for T-0084+).

## Verbs (API surface)

All verbs share JSON bodies between **REST** (`/v1/tickets…`, separate from notes) and **MCP** tools named `ticket_*`. Schemas live under `contracts/verbs/*.schema.json`.

**Actor derivation:** the runtime derives **founder**, **integrator**, or **executor** from the authenticated API key (`deriveTicketActor`) using `ORBITA_TICKETS_FOUNDER_KEY_IDS`, `ORBITA_TICKETS_INTEGRATOR_KEY_IDS` (and deprecated `ORBITA_TICKETS_APPROVER_KEY_IDS` as founder alias). Executors carry `mandate_ids` from `ORBITA_TICKETS_KEY_MANDATES`. Mandates are read-only for executors; `ticket_update_charter` is founder/integrator (hard limits and assigned principals: founder only). Request bodies and MCP tool inputs **never** carry an `actor` field (stray fields are ignored).

| Verb | Purpose |
|------|---------|
| `ticket_create` | Create mandate / epic / task / decision |
| `ticket_list` | Filtered cursor list |
| `ticket_get` | Single ticket (+ optional events) |
| `ticket_approve` | Approval transitions (epic pre-check in response) |
| `ticket_update_charter` | Mandate charter patch with `charter_changed` event |
| `ticket_claim` | Atomic claim + lease |
| `ticket_extend` | Lease renewal |
| `ticket_progress` | Status / owner / next_action updates |
| `ticket_complete` | Done with result links |
| `ticket_block` | Block with reason |
| `ticket_request_decision` | Spawn decision ticket |
| `ticket_comment` | Append-only comment event |
| `ticket_cancel` | Cancel (human rules on proposed) |
| `ticket_review` | Integrator/founder review queue (`review_outcome`: accepted \| needs_changes \| cancel); appends `reviewed` event |
| `ticket_propose` | Create a `decision` with `decision_class=proposal` (status `proposed`); escalates to integrator/founder inbox |
| `ticket_resolve` | Founder or integrator resolves a proposal (`outcome`, `response`, optional `result_refs`) |

### Proposal decisions (`decision_class=proposal`)

Executors (and privileged roles) submit **proposals** under their own **active mandate** via `ticket_propose`. Proposals are not claimed or executed; they wait for `ticket_resolve`. Charter fields: **`proposal_policy.founder_only_types`** (default `charter_change_request`, `access_or_tool_request`) and **`max_open_proposals`** (default 5, server-enforced). Integrators see the inbox with `ticket_list?decision_class=proposal&status=proposed`; proposers use `mine=true` to see outcomes on their submissions.

**Isolation:** cross-agent suggestions are stored under the **proposer’s** mandate (`target.mandate_id` may point elsewhere). Executors only read proposals in their mandate subtree; other bots never see proposal text. Outcomes reach other agents only via integrator/founder follow-up (charter update or new tasks).

**`inputs_from`:** optional provenance on proposals and exception tasks (`{kind, ref, from?}`). Marked **`untrusted_author`** when returned to founder/integrator readers. Executors cannot attach `ticket` inputs outside their readable subtree.

When agent principals are enabled, `ticket_get` and `ticket_list` also set top-level **`untrusted_author: true`** when the create-event actor (or `proposer_api_key_id`) is bound to an `external-agent` principal. Included events get the same flag when their actor key is external. With the flag off the field is absent.

### Cross-mandate read grants (`shares_with`)

Optional charter field **`shares_with`** lists explicit read grants from this mandate to other mandate ids (typically another bot's home mandate). Grants are **read-only**: ticket_list/get and note read for the named scopes only; no writes, approvals, or subtree mutation on the sharer's mandate.

When a grantee principal reads tickets or notes via a grant (enforced in T-0116), payloads that were authored by an **`external-agent`** principal still include the **`untrusted_author`** marker on every read response (REST and MCP), same as subtree reads — grants do not increase trust in foreign-authored text.

Founder or integrator may set `shares_with` via `ticket_update_charter` once runtime patching allows the field (enforcement task may extend the patch allowlist). Until `ORBITA_AGENT_SCOPES_MODE` enforces grants, executors without subtree access must not rely on cross-mandate reads.

**Integrator review queue:** `ticket_list` filters `requires_review`, `reviewed`, and `task_class`. Queue = `requires_review=true` and unreviewed (`reviewed=false`). Executor auto-approved epics/tasks also land in this queue.

**Optimistic concurrency:** `expected_version` on mutating verbs. **Idempotency:** `(client_id, verb, idempotency_key)` unique at runtime.

## Git-sourced tickets (read-only)

Tickets with `source=git` reject **all** transition verbs with HTTP **409** and error code **`GIT_READ_ONLY`**, including `git_ref` pointer — see `errors.schema.json`. Native tickets only in early slices.

## Contracts

- `contracts/common.schema.json` — shared enums and envelopes
- `contracts/charter.schema.json` — mandate charter including **hard_limits** and **soft_constraints**
- `contracts/ticket.schema.json` — ticket record + parent rules
- `contracts/ticket-event.schema.json` — append-only events
- `contracts/soft-breach-event.schema.json` — **soft_breach** payload
- `contracts/errors.schema.json` — stable error shapes
- `contracts/verbs/*` — per-verb request/response

Validate: `node --test packages/lane-tickets/contracts/validate-contracts.test.mjs`

## Pure engine (T-0084 / T-0089)

- **`initialStatusOnCreate`**: mandate create is founder/integrator → `draft`; epic/task/decision initial status from `approval_policy`, role, parent, `risk_tier`, and `precheckEpic` on auto-approve.
- **`precheckEpic`**: structural epic fit (function, risk, caps, active mandate) before integrator epic approve and auto-approve create.
- **Auto-approve on create** (`approval_policy.tasks` / `auto_within_tier`): the engine trusts the **declared** `risk_tier` and `function` on the request body; it does not independently verify them. Integrators review auto-approved epics and tasks via the review queue (see T-0096 `requires_review`).
- **`mandate_status`** on transitions: when ancestor mandate is `draft`, `paused`, or `retired`, **executor** mutating verbs deny with **`MANDATE_NOT_ACTIVE`** (except `ticket_comment`, `ticket_block`, `ticket_request_decision`). Missing `mandate_status` on executor writes is also denied (fail-closed).
- **Ownership**: executor actors carry `mandate_ids`; **`OUTSIDE_MANDATE`** when not in the ticket’s mandate.
- **Fail-closed counters**: server **`hard_limits`** without supplied counters → **`HARD_LIMIT_COUNTERS_MISSING`**.

## Pause gate — what pausing or retiring a mandate does and does not do

Pausing or retiring a mandate makes the ticket API **reject that mandate’s agent writes** (`ticket_create`, `ticket_claim`, `ticket_progress`, `ticket_complete`, `ticket_cancel`, `ticket_extend`, `ticket_approve`) with **`MANDATE_NOT_ACTIVE`**, and agents that read the mandate see `status=paused` or `retired`. It does **not** stop an external agent’s own activity outside Orbita (Grok, Cursor Cloud, etc.) — those agents are governed by their own prompts and platforms.

Effective stops are: (1) the agent’s instructions to check mandate status before acting, (2) revoking or suspending the principal’s API key (E-17/E-19), (3) switching the agent off in its host platform. Only **Orbita-internal** agents (harness runs) can be halted by Orbita itself (`harnesses.enabled=false`).

## Repository (T-0085)

- `TicketRepository` + `FakeTicketRepository` for tests; Postgres SQL builders in `repository.pg.ts`.
- Tenant isolation: every query scoped by `client_id`.
- Append-only `ticket_events` with monotonic `seq`; `soft_breach` payloads recorded as events.
- `getMandateSubtreeHealth` — per-mandate status counts, **`open_exception_tasks`**, and last activity timestamp.

## Does not (this slice)

- No HTTP / MCP runtime (T-0086+)
- No notes API / MCP note_* changes
- No DDL or routes until later tasks

## Verification

```bash
pnpm --filter @orbita/tickets test
```

Golden fixture: `data/simulators/lane-tickets/mandate-epic-task-chain.json`
