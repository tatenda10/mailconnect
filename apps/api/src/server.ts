import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import { getConfig, type Config } from "./config.js";
import { requireIdentity } from "./auth.js";
import { createDatabase, type Database } from "./db.js";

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
      scopes_supported: ["mail:read", "mail:write"],
      resource_documentation: `${config.MCP_RESOURCE_URL}/docs/mcp`,
    });
  });

  app.get("/api/v1/me", requireIdentity(config), (request, response) => {
    response.json({ identity: request.identity });
  });

  return app;
}
