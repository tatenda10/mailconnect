import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import { getConfig, type Config } from "./config.js";
import { requireIdentity } from "./auth.js";
import { createDatabase, type Database } from "./db.js";
import { handleMcpRequest } from "./mcp.js";

export function createApp(config: Config = getConfig(), database: Database | undefined = config.DATABASE_URL ? createDatabase(config.DATABASE_URL) : undefined): Express {
  const app = express();
  app.locals.database = database;
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(cors({ origin: false, credentials: true }));
  app.use(express.json({ limit: "1mb" }));

  app.get("/healthz", (_request, response) => response.json({ status: "ok" }));
  app.get("/readyz", async (_request, response) => {
    if (!database) return response.json({ status: "ok", database: "not_configured" });
    try {
      await database.query("SELECT 1 AS ok");
      return response.json({ status: "ok", database: "ok" });
    } catch {
      return response.status(503).json({ status: "not_ready", database: "unavailable" });
    }
  });

  app.get("/.well-known/oauth-protected-resource", (_request, response) => {
    response.json({
      resource: config.MCP_RESOURCE_URL,
      authorization_servers: [config.OAUTH_ISSUER_URL],
      scopes_supported: ["mail:read"],
      resource_documentation: `${config.MCP_RESOURCE_URL}/docs/mcp`,
    });
  });

  const authenticated = requireIdentity(config, database);

  app.get("/api/v1/me", authenticated, (request, response) => {
    response.json({ identity: request.identity });
  });

  app.get("/api/v1/mailboxes", authenticated, async (request, response) => {
    const identity = request.identity;
    if (!identity || !identity.scopes.includes("mail:read")) {
      return response.status(403).json({ error: "forbidden", code: "mail_read_scope_required" });
    }
    if (!database) return response.status(503).json({ error: "database_unavailable" });
    try {
      const rows = await database.query<any[]>(
        `SELECT m.id, m.label, m.address, m.provider_key, m.status, p.permission_key
           FROM mailboxes m
           JOIN mailbox_permissions p ON p.mailbox_id = m.id
          WHERE m.company_id = ? AND p.user_id = ? AND p.revoked_at IS NULL
          ORDER BY m.address`,
        [identity.companyId, identity.userId],
      );
      return response.json({ mailboxes: rows });
    } catch {
      return response.status(503).json({ error: "mailbox_lookup_failed" });
    }
  });

  app.post("/mcp", authenticated, async (request, response) => {
    if (!request.identity?.scopes.includes("mail:read")) {
      return response.status(403).json({ error: "forbidden", code: "mail_read_scope_required" });
    }
    if (!database) return response.status(503).json({ error: "database_unavailable" });
    try {
      await handleMcpRequest(request, response, database, config, request.identity);
    } catch {
      if (!response.headersSent) response.status(500).json({ error: "mcp_request_failed" });
    }
  });

  return app;
}
