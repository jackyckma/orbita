# Project Agent Guidelines — Orbita

Shared methodologies live in `.agents/instructions/` (from [ai-dev-methodologies](https://github.com/jackyckma/ai-dev-methodologies)).

## Communication language

- Respond to the user in **Traditional Chinese (繁體中文)** unless they ask for another language.
- Keep code, commands, file paths, and quoted source in original language.

## What this project is

**Orbita** is an agent-native, API-first agent system whose primary users are other AI systems (not human chat). See the foundation spec:

- `usr/ORBITA_DESIGN.md` — authoritative design document (read before implementation)

**Not related to:** Jacky's OpenClaw multi-agent orchestration system, or the public `openclaw/openclaw` repo.

## Core architectural constraints (from design)

- API-first, session-based HTTP — no chat bridges, GUI, voice, or browser automation
- Structured JSON I/O by default; natural language is an explicit mode only
- State externalized to Postgres/pgvector — no in-process session state
- Caller (API key) ≠ Client ID (memory/session owner); `client_id` allow-list enforced per key
- Skills bound at session creation and immutable for session lifetime (prompt cache continuity)
- Multi-provider model failover in v1; failover disclosed in `execution_meta`
- Sandbox execution tiers: Local / Docker / SSH / E2B (pluggable)
- Credentials vault: write-once secrets, never exposed to LLM or callers
- Deploy target priority: Docker → Coolify → localhost CLI (deferred). Zeabur is retired; do not restore it.

## Stack

| Item | Value |
|------|-------|
| Language | TypeScript (strict), Node 22 |
| HTTP | Hono + @hono/zod-openapi |
| Validation | Zod |
| Database | Postgres + pgvector via Drizzle ORM |
| Monorepo | pnpm workspaces |
| Container | Docker (primary deploy artifact) |
| Test runner | Vitest |
| App host | `apps/orbita-api` |

## Git branching

| Branch | Purpose |
|--------|---------|
| `main` | Production / deploy branch |
| `feat/*` | Feature branches |

Workflow: branch from `main` → PR → `main`.

**Auto commit/push:** Jacky prefers agents to commit and push after each meaningful wave without asking, unless a critical irreversible decision is pending.

## Wave completion checklist

When a build wave (W0, W1, …) is **shipped** (implementation merged, wave marked done in docs):

1. **Website version log (required)** — Update `apps/orbita-web/public/updates.html`:
   - Add one or more `<li>` bullets under the ship date in `<article class="changelog-day">`, or add a new date section if this is the first entry for that day.
   - Describe what the wave delivered (API routes, admin UX, infra, docs).
   - If the API version string changed (e.g. `0.0.1-w15`), update the intro paragraph `<code>` version on the same page.
2. **Status docs** — `docs/CURRENT_STATUS.md` and the wave table in `docs/product-architecture.md`.
3. **Deploy marketing site** — `./scripts/deploy-web.sh` so https://get-orbita.com/updates reflects the log (API deploys from `main` on Coolify separately).
4. **Smoke** — `GET /v1/health` on production after API changes.

Do not close a wave without updating the version log — it is the public record and prevents forgetting what shipped.

## Deploy

| Item | Value |
|------|-------|
| Platform | Coolify, self-hosted on netcup |
| API application | `orbita-api` (UUID `wtbjxr5k24nsiw624qqa7vl2`) |
| Postgres | `orbita-pg18` |
| Public URL | https://api.get-orbita.com |
| Deploy branch | `main` (GitHub: `jackyckma/orbita`) |
| Health check | `GET /v1/health` (required in v1) |
| Deploy reports | Coolify REST `GET /api/v1` — `docs/personal-steward/portfolio-collectors.md` |

Zeabur hosted this API until November 2026 and is shut down. Do not restore the `zeabur_api` credential or the GraphQL collector.

The deploy collector needs `COOLIFY_BASE_URL` (instance origin, no secret) on the API, plus a token in vault credential `coolify_api` or env `COOLIFY_TOKEN`. Ask for the base URL — do not guess it. Do not commit either value.

## DNS / email (optional)

| Item | Value |
|------|-------|
| DNS provider | Cloudflare |
| Domain | TBD |
| Cloudflare token | Ask founder when DNS changes needed — never commit |

## AI providers

Orbita is a multi-provider system with failover in v1. **For testing and development:**

| Priority | Provider | Env vars |
|----------|----------|----------|
| **Primary** | MiniMax-M3 | `MINIMAX_API_KEY`, `MINIMAX_MODEL`, `MINIMAX_BASE_URL` |
| **Fallback** | Anthropic | `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` |

When failover occurs, responses must include `execution_meta.failover_occurred: true`.

**Orchestration:** `CURSOR_API_KEY` is for `/orchestrate` multi-agent cloud development — not for Orbita runtime LLM calls.

Never print secret values. Keys live in `.env` (gitignored). See `.env.example`.

See `.agents/defaults/ai-providers.md` for founder defaults.

## Documentation to read before non-trivial work

1. `usr/ORBITA_DESIGN.md` — foundation spec
2. `docs/README.md`
3. `docs/CURRENT_STATUS.md`
4. `docs/SESSION_HANDOFF.md` (when resuming)
5. `docs/AGENT_ENV.md` (local vs Cloud Agent capabilities)

Update status docs in the same session when behavior or capabilities change materially.

## Methodology adoption

| Tier | Adopt? | Notes |
|------|--------|-------|
| A (core) | ✅ | All projects |
| B (lane-based) | ✅ | Multi-module API product — adopt as implementation begins |
| C (verification) | ✅ | `agent-verify.sh`, AGENT_ENV |
| D (founder defaults) | ✅ | Zeabur, Cloudflare, AI providers |

## Adopted optional practices

| Practice | Notes |
|----------|-------|
| `cursor-autopilot` | Optional Maker/Checker; cadence **twice daily** (see `docs/autopilot/automations.md`). Not enabled until Cursor Automations are created in the UI. |

## Spec implementation notes

When implementing the design, maintain `docs/implementation-notes.md`:

- Design decisions
- Deviations from `usr/ORBITA_DESIGN.md`
- Tradeoffs
- Open items from Section 16 of the design doc

## Verification before handoff

- Local / Cloud: `./scripts/agent-verify.sh` when present
- Cloud Agents: L0+L1 only unless AGENT_ENV says otherwise
- After deploy: smoke `GET /v1/health` on staging URL (L4)
