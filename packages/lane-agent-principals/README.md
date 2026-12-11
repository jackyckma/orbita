# `@orbita/lane-agent-principals`

**E-17 — per-agent identity, tool scopes, and append-only audit** (which agent called Orbita, what it was allowed to do, allow/deny without logging bodies).

| Doc | Use |
|-----|-----|
| [INTERFACE.md](./INTERFACE.md) | Lane contract: flags, tenancy, scope vocabulary, rollout modes, related tasks |
| [Grok Bot pilot activation](../../docs/personal-steward/grok-bot-pilot-activation.md) | Founder checklist to enable tickets + external Grok executors on the personal hub |

## Feature flags (default off)

| Environment variable | Default | Effect when off |
|----------------------|---------|-----------------|
| `ORBITA_AGENT_PRINCIPALS_ENABLED` | `0` | No optional DDL, no principal rows, no caller behaviour change |
| `ORBITA_AGENT_SCOPES_MODE` | `off` | No scope evaluation (`shadow` / `enforce` documented in INTERFACE.md) |

Production flag changes and external-agent principals are founder-gated (see [D-006](../../docs/autopilot/decisions.json) and INTERFACE.md).

## Package layout

- `contracts/` — JSON Schemas for principals, scopes, audit events
- `drizzle/` — optional DDL (applied when principals are enabled at API boot)
- `src/` — repository, admin routes, scope checks (mounted only when flags are on)
- Tests live next to `src/`; this README is orientation only — no runtime logic here.