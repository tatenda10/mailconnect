import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { Database } from "./db.js";
import type { Config } from "./config.js";
import type { Identity } from "./auth.js";
import { listFolders, readMessage, searchMessages } from "./mail.js";

function textResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

const readSecurity = { securitySchemes: [{ type: "oauth2", scopes: ["mail:read"] }] };

export function createMcpServer(database: Database, config: Config, identity: Identity): McpServer {
  const server = new McpServer({ name: "Upick Mail Connect", version: "0.1.0" });
  server.registerTool(
    "list_mailboxes",
    { description: "List mailboxes granted to the authenticated user.", inputSchema: {}, _meta: readSecurity },
    async () => {
      const rows = await database.query<any[]>(
        `SELECT m.address, m.label, m.provider_key, m.status, p.permission_key
           FROM mailboxes m JOIN mailbox_permissions p ON p.mailbox_id = m.id
          WHERE m.company_id = ? AND p.user_id = ? AND p.revoked_at IS NULL
          ORDER BY m.address`,
        [identity.companyId, identity.userId],
      );
      return textResult({ mailboxes: rows });
    },
  );
  server.registerTool(
    "list_folders",
    { description: "List folders in an authorized mailbox.", inputSchema: { mailbox: z.string().email() }, _meta: readSecurity },
    async ({ mailbox }) => textResult(await listFolders(database, config, identity, mailbox)),
  );
  server.registerTool(
    "search_email",
    {
      description: "Search an authorized mailbox read-only by envelope fields.",
      inputSchema: { mailbox: z.string().email(), folder: z.string().default("INBOX"), query: z.string().default("") },
      _meta: readSecurity,
    },
    async ({ mailbox, folder, query }) => textResult(await searchMessages(database, config, identity, mailbox, folder, query)),
  );
  server.registerTool(
    "read_email",
    {
      description: "Read one authorized email by its folder UID, read-only.",
      inputSchema: { mailbox: z.string().email(), folder: z.string().default("INBOX"), ref: z.string().min(1) },
      _meta: readSecurity,
    },
    async ({ mailbox, folder, ref }) => textResult(await readMessage(database, config, identity, mailbox, folder, ref)),
  );
  return server;
}

export async function handleMcpRequest(
  request: any,
  response: any,
  database: Database,
  config: Config,
  identity: Identity,
) {
  const server = createMcpServer(database, config, identity);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  response.on("close", () => void transport.close());
  await server.connect(transport);
  await transport.handleRequest(request, response, request.body);
}
