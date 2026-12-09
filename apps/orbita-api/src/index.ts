import { serve } from "@hono/node-server";
import { OpenAPIHono } from "@hono/zod-openapi";
import {
  createAdminAuthMiddleware,
  createAdminConsoleRoutes,
  createAdminDb,
  createAdminHarnessRoutes,
  createAdminObservabilityRoutes,
  createAdminSessionRoutes,
  createAdminSettingsRoutes,
  createDeviceAuthRoutes,
  loadDeploymentHttpPolicy,
} from "@orbita/admin";
import {
  createAgentTurnRunner,
  createCapabilitiesResponse,
  createSessionSummarizer,
  loadAgentEnv,
} from "@orbita/agent";
import {
  createAdminRoutes,
  createAuthDb,
  createAuthMiddleware,
  createRateLimitMiddleware,
  getAuth,
  listApiKeys,
} from "@orbita/auth";
import {
  createCredentialAdminRoutes,
  createCredentialListRoutes,
  createCredentialsDb,
  resolveCredentialSecret,
} from "@orbita/credentials";
import {
  createMemoryDb,
  createMemoryRoutes,
  createNoteLink,
  createNoteRoutes,
  getMemoryByKey,
  getMemoryContext,
  getNoteById,
  loadMemoryEnv,
  embeddingStatusSnapshot,
  searchNotes,
  setEmbedLogger,
  startEmbedBackfill,
  startEmbeddingSelfTest,
  upsertMemory,
  upsertNote,
} from "@orbita/memory";
import {
  createErrorHandler,
  createHealthRoutes,
  createLogger,
  getRequestId,
  inputToPromptText,
  loadPlatformEnv,
  logRequest,
  requestIdMiddleware,
  resolveHubClientId,
} from "@orbita/platform";
import { createSchedulerRoutes, createSchedulerDb, runScheduledAgentMessage, startSchedulerTick } from "@orbita/scheduler";
import {
  createSessionRoutes,
  createSessionsDb,
  getSessionForClient,
  type AgentTurnRunner,
} from "@orbita/sessions";
import {
  createTrajectoryRoutes,
  createTrajectoryDb,
  logTrajectoryEvent,
} from "@orbita/trajectory";
import { createProfileRoutes } from "@orbita/profiles";
import {
  HARNESS_CAPABILITIES,
  createHarnessDb,
  createHarnessRoutes,
  startHarnessTick,
} from "@orbita/harness";
import {
  bindHubChatTools,
  createOrbitaMcpHandler,
  HUB_CHAT_TOOL_SPECS,
  HUB_START_HERE_KEY,
} from "@orbita/mcp";
import {
  PERSONAL_JACKY_CLIENT_ID,
  createPortfolioDb,
  createPostgresCharterStore,
  personalJackyCharterSeeds,
  seedProjectCharters,
} from "@orbita/portfolio";
import { createPortfolioGitCollector } from "./portfolio-git-collector.js";
import {
  buildOAuthConfig,
  createMcpAuthMiddleware,
  createOAuthDb,
  createOAuthMetadataRoutes,
  createOAuthRoutes,
  loadOAuthEnv,
  requireMcpScope,
} from "@orbita/oauth";
import { createInboundEmailRoutes } from "./inbound-email.js";
import { mountTicketRoutesIfEnabled } from "./tickets-mount.js";
import {
  authorizeAgentTool,
  bootstrapLegacyFullPrincipals,
  externalKeysFor,
  loadPrincipalsRuntime,
  overlayPrincipalMandates,
  principalMandateIds,
  principalMcpFields,
} from "./agent-principals-runtime.js";
import { isMcpAccessLogEnabled, logMcpRequest } from "./mcp-access-log.js";
import { buildMcpTicketsDeps } from "./mcp-tickets-deps.js";
import { registerPublicCallerOpenApiRoute } from "./openapi-public.js";
import { runMigrations } from "./migrate.js";
import { createE2eMockTurnRunner } from "./e2e-mock.js";
import { parseChatBudgetEur } from "./chat/budget.js";
import { createChatConsoleRoutes } from "./chat/console.js";
import { createChatRoutes } from "./chat/routes.js";
import { createPostgresChatDeps } from "./chat/store.js";
import { attachChatUsage, createChatTurnRunner } from "./chat/turn.js";
import { isPoeBotEnabled, parsePoeAllowedUserIds, poeModelBot } from "./poe/auth.js";
import { createPoeModelClient } from "./poe/model.js";
import { mountPoeBot } from "./poe/routes.js";
import { createPoeHubTools } from "./poe/tools.js";
import { createPortfolioZeaburCollector } from "./portfolio-zeabur-collector.js";
import { createPostgresExecutorStore } from "./executor-store.js";

const E2E_MOCK = process.env.ORBITA_E2E_MOCK === "1";

const VERSION = "0.0.1-w36";
const env = loadPlatformEnv();
const agentEnv = loadAgentEnv();
const memoryEnv = loadMemoryEnv();
const logger = createLogger(env.NODE_ENV);

if (!env.DATABASE_URL) {
  logger.error("DATABASE_URL is required");
  process.exit(1);
}

if (!env.ORBITA_ADMIN_TOKEN) {
  logger.error("ORBITA_ADMIN_TOKEN is required for admin routes");
  process.exit(1);
}

if (!env.ORBITA_SECRETS_KEY) {
  logger.error("ORBITA_SECRETS_KEY is required for credential vault");
  process.exit(1);
}

await runMigrations(env.DATABASE_URL, logger);

const authDb = createAuthDb(env.DATABASE_URL);
const sessionsDb = createSessionsDb(env.DATABASE_URL);
const memoryDb = createMemoryDb(env.DATABASE_URL);
const portfolioDb = createPortfolioDb(env.DATABASE_URL);
const charterStore = createPostgresCharterStore(portfolioDb);
const hubClientId = resolveHubClientId(env);
const charterSeed = await seedProjectCharters(charterStore, {
  clientId: PERSONAL_JACKY_CLIENT_ID,
  seeds: personalJackyCharterSeeds,
});
logger.info(
  {
    client_id: PERSONAL_JACKY_CLIENT_ID,
    inserted: charterSeed.inserted.length,
    unchanged: charterSeed.unchanged.length,
    left_edited: charterSeed.left_edited.length,
  },
  "project charter seed",
);
const trajectoryDb = createTrajectoryDb(env.DATABASE_URL);
const schedulerDb = createSchedulerDb(env.DATABASE_URL);
const harnessDb = createHarnessDb(env.DATABASE_URL);
const oauthDb = createOAuthDb(env.DATABASE_URL);
const credentialsDb = createCredentialsDb(env.DATABASE_URL);
const adminDb = createAdminDb(env.DATABASE_URL);
const executorStore = createPostgresExecutorStore(env.DATABASE_URL);

await loadDeploymentHttpPolicy(adminDb);

const publicBaseUrl =
  env.ORBITA_PUBLIC_BASE_URL ?? `http://${env.HOST === "0.0.0.0" ? "127.0.0.1" : env.HOST}:${env.PORT}`;

const oauthConfig = buildOAuthConfig(loadOAuthEnv(), publicBaseUrl);
const mcpAuthMiddleware = createMcpAuthMiddleware(authDb, oauthConfig);

const authMiddleware = createAuthMiddleware(authDb);
const rateLimitMiddleware = createRateLimitMiddleware(
  authDb,
  env.RATE_LIMIT_PER_MINUTE,
);
const adminAuthMiddleware = createAdminAuthMiddleware(
  env.ORBITA_ADMIN_TOKEN,
  env.ORBITA_SECRETS_KEY,
);
const sessionSummarizer = createSessionSummarizer(agentEnv);

const assertSessionOwner = (sessionId: string, clientId: string) =>
  getSessionForClient(sessionsDb, sessionId, clientId).then(() => undefined);

const sharedAgentDeps = {
  resolveCredential: (clientId: string, name: string) =>
    resolveCredentialSecret(credentialsDb, env.ORBITA_SECRETS_KEY!, clientId, name),
  putMemory: (clientId: string, key: string, content: string) =>
    upsertMemory(memoryDb, clientId, key, content, memoryEnv),
  getMemory: (clientId: string, key: string) => getMemoryByKey(memoryDb, clientId, key),
  putNote: async (
    clientId: string,
    input: {
      id?: string;
      title?: string | null;
      body: string;
      frontmatter?: Record<string, unknown>;
    },
  ) => {
    const note = await upsertNote(memoryDb, clientId, input, memoryEnv);
    return {
      id: note.id,
      title: note.title,
      updated_at: note.updated_at,
    };
  },
  getNote: async (clientId: string, id: string) => {
    const note = await getNoteById(memoryDb, clientId, id);
    if (!note) return null;
    return {
      id: note.id,
      title: note.title,
      body: note.body,
      frontmatter: note.frontmatter,
      updated_at: note.updated_at,
    };
  },
  linkNotes: async (clientId: string, fromId: string, toId: string, rel: string) => {
    const link = await createNoteLink(memoryDb, clientId, fromId, toId, rel);
    return {
      from_id: link.from_id,
      to_id: link.to_id,
      rel: link.rel,
    };
  },
  searchNotes: async (clientId: string, query: string, topK?: number) =>
    searchNotes(memoryDb, clientId, query, memoryEnv, topK ?? memoryEnv.MEMORY_TOP_K ?? 8),
  onToolTrace: (event: {
    phase: "start" | "complete";
    tool_name: string;
    sessionId: string;
    clientId: string;
    args?: Record<string, unknown>;
    success?: boolean;
    error?: string;
    duration_ms?: number;
  }) => {
    logTrajectoryEvent(trajectoryDb, {
      sessionId: event.sessionId,
      clientId: event.clientId,
      eventType: event.phase === "start" ? "tool_call_start" : "tool_call_complete",
      payload: {
        tool_name: event.tool_name,
        args: event.args,
        success: event.success,
        error: event.error,
        duration_ms: event.duration_ms,
      },
    });
  },
};

const baseTurnRunner = E2E_MOCK
  ? createE2eMockTurnRunner()
  : createAgentTurnRunner(agentEnv, sharedAgentDeps);

const chatRunTurn = E2E_MOCK
  ? attachChatUsage(createE2eMockTurnRunner(), logger)
  : createChatTurnRunner(
      agentEnv,
      {
        ...sharedAgentDeps,
        extraTools: bindHubChatTools({
          clientId: hubClientId,
          memoryDb,
          memoryEnv,
          credentialsDb,
          secretsKey: env.ORBITA_SECRETS_KEY!,
          hubClientId,
          charters: charterStore,
          executorStore,
          allowExecutorUpdate: true,
          listTools: () => [
            ...HUB_CHAT_TOOL_SPECS.map((spec) => ({
              name: spec.name,
              description: spec.description,
            })),
            {
              name: "web_search",
              description: "Search the public web. Returns titles, URLs, and snippets.",
            },
          ],
        }),
      },
      logger,
    );
const runTurn: AgentTurnRunner = async (args) => {
  const memoryContext =
    args.memoryContext !== undefined
      ? args.memoryContext
      : await getMemoryContext(memoryDb, args.session.clientId, {
          queryText: inputToPromptText(args.userInput),
          env: memoryEnv,
        });
  const result = await baseTurnRunner({ ...args, memoryContext });
  await logTrajectoryEvent(trajectoryDb, {
    sessionId: args.session.id,
    clientId: args.session.clientId,
    eventType: "turn_complete",
    payload: {
      execution_meta: result.execution_meta,
      user_input: args.userInput,
    },
  });
  return result;
};

const portfolioSystemCollectors = {
  portfolio_git: createPortfolioGitCollector({
    credentialsDb,
    secretsKey: env.ORBITA_SECRETS_KEY,
    memoryDb,
    memoryEnv,
    logger,
  }),
  portfolio_zeabur: createPortfolioZeaburCollector({
    credentialsDb,
    secretsKey: env.ORBITA_SECRETS_KEY!,
    memoryDb,
    memoryEnv,
    logger,
  }),
};

const app = new OpenAPIHono();
app.onError(createErrorHandler(logger));
app.use("*", requestIdMiddleware);
app.use("*", async (c, next) => {
  const started = Date.now();
  await next();
  logRequest(logger, c, c.res.status, Date.now() - started);
});

app.route("/", createAdminConsoleRoutes({ assetVersion: VERSION }));
app.route("/", createChatConsoleRoutes({ assetVersion: VERSION }));

app.route("/", createOAuthMetadataRoutes(oauthConfig));
app.route(
  "/",
  createOAuthRoutes({ oauthDb, authDb, config: oauthConfig }),
);

const mcpTicketsDeps = buildMcpTicketsDeps(env, env.DATABASE_URL!);
const principalsRuntime = loadPrincipalsRuntime(env.DATABASE_URL!);
if (principalsRuntime.enabled) {
  const keys = await listApiKeys(authDb);
  const bindings = keys.flatMap((key) =>
    key.state === "active" || key.state === "suspended"
      ? key.allowed_client_ids.map((client_id) => ({
          api_key_id: key.id,
          client_id,
        }))
      : [],
  );
  await bootstrapLegacyFullPrincipals(principalsRuntime, bindings, logger);
}

app.all("/v1/mcp", mcpAuthMiddleware, requireMcpScope("sessions:use"), async (c) => {
  const started = Date.now();
  const auth = getAuth(c);
  const { mandateIds = null, ...principalFields } = await principalMcpFields(
    principalsRuntime,
    auth.clientId,
    auth.apiKey.id,
    logger,
    async (ticketId) => {
      if (!mcpTicketsDeps.tickets) return null;
      const loaded = await mcpTicketsDeps.tickets.repository.get({
        client_id: auth.clientId,
        ticket_id: ticketId,
      });
      return loaded.ok ? loaded.value.ticket.function : null;
    },
  );
  const tickets = mcpTicketsDeps.tickets
    ? {
        ...mcpTicketsDeps.tickets,
        actorConfig: overlayPrincipalMandates(
          mcpTicketsDeps.tickets.actorConfig,
          auth.apiKey.id,
          mandateIds,
        ),
      }
    : undefined;
  const handler = createOrbitaMcpHandler({
    clientId: auth.clientId,
    keyPrefix: auth.apiKey.keyPrefix,
    keyLabel:
      auth.apiKey.label?.trim() && auth.apiKey.label.trim().length > 0
        ? auth.apiKey.label.trim()
        : null,
    apiKeyId: auth.apiKey.id,
    scopes: auth.apiKey.scopes,
    memoryDb,
    memoryEnv,
    credentialsDb,
    secretsKey: env.ORBITA_SECRETS_KEY!,
    version: VERSION,
    hubClientId,
    charters: charterStore,
    ticketsEnabled: mcpTicketsDeps.ticketsEnabled,
    tickets,
    executorStore,
    ...principalFields,
  });
  const raw = c.req.raw;
  const logEnabled = isMcpAccessLogEnabled(env.ORBITA_MCP_ACCESS_LOG);
  // GET SSE stays open for the client. Clone only when we will read a finite body.
  const loggedRequest = logEnabled && raw.method !== "GET" ? raw.clone() : raw;
  const response = await handler(raw);
  if (logEnabled) {
    await logMcpRequest(logger, {
      requestId: getRequestId(c),
      request: loggedRequest,
      response,
      durationMs: Date.now() - started,
      accessLog: env.ORBITA_MCP_ACCESS_LOG,
    });
  }
  return response;
});

app.route(
  "/v1",
  createHealthRoutes(VERSION, {
    embeddingStatus: () => embeddingStatusSnapshot(memoryEnv),
  }),
);
app.route("/v1", createProfileRoutes());

app.route("/v1/auth", createDeviceAuthRoutes(
  adminDb,
  env.ORBITA_SECRETS_KEY,
  env.ORBITA_ADMIN_TOKEN,
  publicBaseUrl,
));

const adminApp = new OpenAPIHono();
adminApp.use("*", adminAuthMiddleware);
adminApp.route("/", createAdminSessionRoutes(env.ORBITA_ADMIN_TOKEN, env.ORBITA_SECRETS_KEY));
adminApp.route("/", createAdminSettingsRoutes(adminDb));
adminApp.route("/", createAdminObservabilityRoutes(adminDb, {
  defaultRateLimitPerMinute: env.RATE_LIMIT_PER_MINUTE,
  quotas: {
    sessionsPerDay: env.ORBITA_QUOTA_SESSIONS_PER_DAY,
    messagesPerDay: env.ORBITA_QUOTA_MESSAGES_PER_DAY,
  },
}));
adminApp.route("/", createAdminHarnessRoutes(adminDb));
// PUT/PATCH/DELETE /v1/admin/credentials/{client_id}/{name} — vault rotation (T-0099)
adminApp.route(
  "/",
  createCredentialAdminRoutes(credentialsDb, env.ORBITA_SECRETS_KEY!),
);
adminApp.route("/", createAdminRoutes(authDb));
if (principalsRuntime.adminRoutes) {
  adminApp.route("/", principalsRuntime.adminRoutes);
}

app.route("/v1/admin", adminApp);

const chatDeps = createPostgresChatDeps({
  clientId: hubClientId,
  budgetEur: parseChatBudgetEur(process.env.ORBITA_CHAT_MONTHLY_BUDGET_EUR),
  providerPref: process.env.ORBITA_CHAT_PROVIDER,
  agentEnv,
  now: () => new Date(),
  sessionsDb,
  memoryDb,
  runTurn: chatRunTurn,
  summarizer: sessionSummarizer,
});
const chatApi = new OpenAPIHono();
chatApi.use("*", adminAuthMiddleware);
chatApi.route("/", createChatRoutes(chatDeps));
app.route("/v1/chat", chatApi);

app.route(
  "/v1",
  createInboundEmailRoutes({
    inboundEnv: {
      ORBITA_INBOUND_EMAIL_TOKEN: env.ORBITA_INBOUND_EMAIL_TOKEN,
      ORBITA_INBOUND_CLIENT_ID: env.ORBITA_INBOUND_CLIENT_ID,
      ORBITA_INBOUND_AGENT_PROFILE: env.ORBITA_INBOUND_AGENT_PROFILE,
      ORBITA_INSTANCE_FROM_EMAIL: env.ORBITA_INSTANCE_FROM_EMAIL,
    },
    sessionsDb,
    memoryDb,
    memoryEnv,
    trajectoryDb,
    runTurn,
    summarizer: sessionSummarizer,
  }),
);

// Public caller OpenAPI: GET /v1/openapi.json (filtered; registered before auth middleware).
registerPublicCallerOpenApiRoute(app, VERSION);

const protectedApp = new OpenAPIHono();
protectedApp.use("*", authMiddleware);
protectedApp.use("*", rateLimitMiddleware);

protectedApp.get("/whoami", (c) => {
  const auth = getAuth(c);
  const label =
    auth.apiKey.label?.trim() && auth.apiKey.label.trim().length > 0
      ? auth.apiKey.label.trim()
      : null;
  return c.json({
    client_id: auth.clientId,
    key_prefix: auth.apiKey.keyPrefix,
    key_label: label,
    scopes: auth.apiKey.scopes,
  });
});

protectedApp.get("/capabilities", (c) =>
  c.json(
    {
      ...createCapabilitiesResponse(publicBaseUrl),
      harness: HARNESS_CAPABILITIES,
    },
    200,
  ),
);

protectedApp.route("/", createSessionRoutes(sessionsDb, runTurn, sessionSummarizer, {
  sessionsPerDay: env.ORBITA_QUOTA_SESSIONS_PER_DAY,
  messagesPerDay: env.ORBITA_QUOTA_MESSAGES_PER_DAY,
}));
protectedApp.route("/", createMemoryRoutes(memoryDb, memoryEnv));
protectedApp.route(
  "/",
  createNoteRoutes(
    memoryDb,
    memoryEnv,
    principalsRuntime.enabled
      ? { externalAgentKeyIds: (clientId) => externalKeysFor(principalsRuntime, clientId) }
      : undefined,
  ),
);
protectedApp.route("/", createTrajectoryRoutes(trajectoryDb, assertSessionOwner));
protectedApp.route("/", createSchedulerRoutes(schedulerDb, assertSessionOwner));
protectedApp.route(
  "/",
  createHarnessRoutes({
    harnessDb,
    sessionsDb,
    memoryDb,
    memoryEnv,
    runTurn,
    summarizer: sessionSummarizer,
    systemCollectors: portfolioSystemCollectors,
  }),
);
protectedApp.route("/", createCredentialListRoutes(credentialsDb));

mountTicketRoutesIfEnabled(protectedApp, {
  databaseUrl: env.DATABASE_URL!,
  platformEnv: env,
  logger,
  externalAgentKeyIds: principalsRuntime.enabled
    ? (clientId) => externalKeysFor(principalsRuntime, clientId)
    : undefined,
  principalMandateIds: principalsRuntime.enabled
    ? (clientId, apiKeyId) =>
        principalMandateIds(principalsRuntime, clientId, apiKeyId)
    : undefined,
  authorizeScope:
    principalsRuntime.enabled && principalsRuntime.scopesMode !== "off"
      ? async ({ clientId, apiKeyId, tool, args }) => {
          const bound = await principalsRuntime.repo!.getPrincipalByApiKeyId(
            clientId,
            apiKeyId,
          );
          return authorizeAgentTool({
            runtime: principalsRuntime,
            clientId,
            apiKeyId,
            tool,
            args,
            logger,
            bound: bound
              ? {
                  id: bound.id,
                  kind: bound.kind,
                  status: bound.status,
                  scopes: bound.scopes,
                  mandate_ids: bound.mandate_ids,
                }
              : null,
            surface: "rest",
            loadTicketFunction: async (ticketId) => {
              if (!mcpTicketsDeps.tickets) return null;
              const loaded = await mcpTicketsDeps.tickets.repository.get({
                client_id: clientId,
                ticket_id: ticketId,
              });
              return loaded.ok ? loaded.value.ticket.function : null;
            },
          });
        }
      : undefined,
});

// Poe checks its own bot access key. It is not on the admin, API-key, or OAuth paths.
// Flag off still registers 404 so this URL does not fall through into caller auth.
const poeEnabled = isPoeBotEnabled(process.env);
mountPoeBot(app, {
  enabled: poeEnabled,
  deps: poeEnabled
    ? {
        accessKey: process.env.ORBITA_POE_ACCESS_KEY,
        allowedUserIds: parsePoeAllowedUserIds(process.env.ORBITA_POE_ALLOWED_USER_IDS),
        modelBot: poeModelBot(process.env.ORBITA_POE_MODEL_BOT),
        clientId: hubClientId,
        readStartHere: (clientId) => getMemoryByKey(memoryDb, clientId, HUB_START_HERE_KEY),
        tools: createPoeHubTools({
          clientId: hubClientId,
          memoryDb,
          memoryEnv,
          credentialsDb,
          secretsKey: env.ORBITA_SECRETS_KEY!,
          hubClientId,
          charters: charterStore,
          executorStore,
        }),
        callModel: createPoeModelClient(),
        logger,
      }
    : undefined,
});

app.route("/v1", protectedApp);

startSchedulerTick(
  schedulerDb,
  async (job) => {
    logger.info({ job_id: job.id, session_id: job.sessionId }, "scheduler tick");
    await logTrajectoryEvent(trajectoryDb, {
      sessionId: job.sessionId,
      clientId: job.clientId,
      eventType: "scheduled_job_tick",
      payload: { task: job.task, output_routing: job.outputRouting },
    });

    const agentResult = await runScheduledAgentMessage(
      sessionsDb,
      job.sessionId,
      job.clientId,
      job.task as Record<string, unknown>,
      runTurn,
      sessionSummarizer,
    );
    if (agentResult.ran) {
      logger.info({ job_id: job.id, session_id: job.sessionId }, "scheduled agent_message completed");
      await logTrajectoryEvent(trajectoryDb, {
        sessionId: job.sessionId,
        clientId: job.clientId,
        eventType: "scheduled_agent_turn",
        payload: { task: job.task },
      });
    } else if (agentResult.error) {
      logger.warn(
        { job_id: job.id, session_id: job.sessionId, error: agentResult.error },
        "scheduled agent_message failed",
      );
    }
  },
  logger,
);

startHarnessTick(
  harnessDb,
  sessionsDb,
  runTurn,
  {
    memoryDb,
    memoryEnv,
    systemCollectors: portfolioSystemCollectors,
  },
  sessionSummarizer,
  logger,
);

logger.info(
  { host: env.HOST, port: env.PORT, version: VERSION },
  "starting orbita-api",
);

setEmbedLogger(logger);

serve(
  {
    fetch: app.fetch,
    hostname: env.HOST,
    port: env.PORT,
  },
  (info) => {
    logger.info(
      { url: `http://${info.address}:${info.port}`, admin: `/admin` },
      "orbita-api listening",
    );
    startEmbeddingSelfTest(memoryEnv, logger);
    // ORBITA_EMBED_BACKFILL=1 enables background note embedding backfill.
    startEmbedBackfill(memoryDb, memoryEnv, logger);
  },
);
