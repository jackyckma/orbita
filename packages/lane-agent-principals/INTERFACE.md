---
status: implemented
maintained_by: ai-agents
created: 2026-10-14
purpose: Per-agent identity and tool-level scopes (E-17 tier 1).
related: docs/autopilot/roadmap.json (E-17), docs/autopilot/decisions.json (D-006)
---

# Lane — Agent principals (E-17)

## Summary

This lane owns **`packages/lane-agent-principals/`** only. It answers: **which agent** called Orbita, **what it was allowed to do**, and an **append-only audit** of allow/deny decisions — without logging payload bodies.

Runtime persistence is the optional DDL plus repository (T-0108). Admin CRUD, MCP scope checks, and `untrusted_author` on reads are mounted only when the flags below are on. Flags off leave caller responses unchanged.

## Feature flags

| Env | Values | Default | Meaning |
|-----|--------|---------|---------|
| `ORBITA_AGENT_PRINCIPALS_ENABLED` | `0` \| `1` | `0` | When `0`, no DDL, no principal rows, no behaviour change. When `1`, optional migrations and repository run at API boot (T-0108). |
| `ORBITA_AGENT_SCOPES_MODE` | `off` \| `shadow` \| `enforce` | `off` | **`off`**: no scope evaluation. **`shadow`**: evaluate scopes, write **`would-deny`** audit rows, never block. **`enforce`**: deny with stable error codes when scope missing. |

Parsing follows existing Orbita convention: explicit `0`/`1` for the enable flag; scopes mode is a string enum.

**Founder-only (D-006):** switching production from `shadow` to `enforce`, and creating principals for real external agents, are not automated by Maker/Checker.

## Tenancy

- Every `agent_principal` and `agent_audit` row carries **`client_id`** from the authenticated context only.
- Repository queries must include a **`client_id` predicate** on every read/write (T-0108).
- Principals never span tenants; `mandate_ids` refer to mandates within the same `client_id`.

## Principals (`principal.schema.json`)

| Field | Notes |
|-------|--------|
| `kind` | `human` \| `claude` \| `cursor` \| `external-agent` \| `internal-worker` |
| `bound_api_key_id` | Binds one API key id or stable OAuth grant id to this principal |
| `scopes` | See scope vocabulary below |
| `mandate_ids` | Ticket mandate roots this agent may operate under |
| `status` | `active` \| `suspended` \| `revoked` |

### Legacy-full bootstrap

When `ORBITA_AGENT_PRINCIPALS_ENABLED=1`, API startup creates one **`legacy-full`** principal per active API key and each of its `allowed_client_ids` (name `legacy-full`, kind `human`, all scopes in `ALL_AGENT_SCOPES`). Existing callers therefore keep full access until you bind a narrower principal intentionally.

### OAuth grant identity

OAuth access tokens always carry an `api_key_id` claim:

- Consent-bound Orbita keys use the real `api_keys.id`.
- Otherwise the value is `oauth-grant:<refresh_token_row_uuid>` (stable for the life of that grant; refresh reuses the stored id).
- Pre-change tokens without the claim still authenticate as the shared placeholder `oauth` (never privileged in ticket allowlists).

Bind bot principals with `bound_api_key_id` set to either a real key id or the grant id string.

### Trust and external agents

`kind=external-agent` content is **untrusted**. When principals are enabled, `ticket_get` / `ticket_list` (and included events) and note get/list/search set `untrusted_author: true` when the author API key is bound to an external-agent principal. Proposal text wrapping is unchanged.

## Scope vocabulary (`scopes.schema.json`)

| Scope | Typical use |
|-------|-------------|
| `tickets:read` | List/get tickets in bound mandate subtree |
| `tickets:claim` | `ticket_claim` |
| `tickets:write:<function>` | Create/progress tickets for function `dev` \| `infra` \| … |
| `tickets:approve` | Human integrator/founder approvals (replaces key-id allowlists when enforce is on) |
| `notes:read` | Note get/list, and read-only `dispatch_status` |
| `notes:write` | Note put (restricted by mandate/project in T-0112) |
| `github:read` | `github_*` MCP tools |
| `automation:trigger` | `trigger_automation`, `wake_targets` |
| `dispatch:cursor` | `dispatch_cursor_agent`. Unbound keys are not restricted; only a bound principal must hold this scope. |
| `admin` | Admin token routes |
| `sessions:use` | Legacy OAuth scope; retained for existing connectors |

Every MCP tool declares required scopes in `packages/lane-mcp/src/tool-scopes.ts`. A test fails if a registered tool is missing from that table. `orbita_whoami` and `orbita_start_here` are open. Unbound keys skip the check. `shadow` writes `would-deny` and still runs the tool. `enforce` returns a tool error whose text starts with `scope_denied`. A non-active principal is denied in both shadow and enforce, except the two open tools. Transition tools (`ticket_progress` and the other stored-ticket writes) require `tickets:write:<function>` for the ticket's stored function. A bound principal's `mandate_ids` replace `ORBITA_TICKETS_KEY_MANDATES` for that key.

## Audit events (`agent-audit-event.schema.json`)

Append-only **`agent_audit`** rows record:

- `principal_id`, `surface` (`rest` \| `mcp`), `operation` (route template or tool name)
- `decision`: `allow` \| `deny` \| `would-deny`
- `reason_code` — stable code, **no** request/response bodies, note text, or secrets
- `at`

Shadow mode writes **`would-deny`** instead of blocking; enforce mode writes **`deny`** and returns 403.

## Rollout modes (behaviour summary)

```
off     → no evaluation; identical to pre-E-17
shadow  → evaluate + audit would-deny; callers still succeed
enforce → evaluate + audit deny; caller blocked when scope missing
```

OAuth MCP stores the identity id on `oauth_authorization_codes.api_key_id`, `oauth_refresh_tokens.api_key_id`, and the access-token claim `api_key_id` (real key or `oauth-grant:<uuid>`). A suspended, revoked, or expired consent-bound key rejects the token. `orbita_whoami` reports `key_prefix` / `key_label` for real keys; with principals enabled it also returns `principal_id` and `principal_scopes` when a row is bound.

## Contracts

- `contracts/common.schema.json` — shared enums
- `contracts/scopes.schema.json` — scope vocabulary
- `contracts/principal.schema.json` — `agent_principal` record
- `contracts/agent-audit-event.schema.json` — audit row shape

Validate:

```bash
node --test packages/lane-agent-principals/contracts/validate-contracts.test.mjs
```

Golden fixture: `data/simulators/lane-agent-principals/sample-principals.json`

## Admin routes (only when `ORBITA_AGENT_PRINCIPALS_ENABLED=1`)

Admin token (`x-orbita-admin-token`) only. With the flag off these paths are not mounted.

| Method | Path | Body / query |
|--------|------|----------------|
| `POST` | `/v1/admin/agent-principals` | `client_id`, `kind`, `name`, `bound_api_key_id`, `scopes`, `mandate_ids`, optional `status` |
| `GET` | `/v1/admin/agent-principals` | `client_id` |
| `GET` | `/v1/admin/agent-principals/{id}` | `client_id` |
| `PATCH` | `/v1/admin/agent-principals/{id}` | `client_id` plus any of `kind`, `name`, `bound_api_key_id`, `scopes`, `mandate_ids`, `status` |
| `GET` | `/v1/admin/agent-audit` | `client_id`, optional `principal_id`, optional `limit` |

`GET /v1/admin/agent-audit` is how a hub caller reads `would-deny` rows (`decision`, `operation`, `reason_code`). No new MCP tool.

Binding is `bound_api_key_id` on create and patch. One key id per `client_id`.

## Does not

- No change to `api_keys` format or existing keys
- No production flag flip and no key minting in this slice

## Verification

```bash
pnpm --filter @orbita/agent-principals test
```

Local tier-A smoke (script only; `DRY_RUN=1` or `ORBITA_E2E_MOCK=1`): `./scripts/agent-principals-verify-local.sh` — see `scripts/agent-principals-verify-local.sh`.
