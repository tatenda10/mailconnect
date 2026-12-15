import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { Database } from "./db.js";
import type { Config } from "./config.js";
import type { Identity } from "./auth.js";
import { listFolders, readMessage, searchMessages } from "./mail.js";
import { createHash, randomUUID } from "node:crypto";
import { encryptMailboxSecret, decryptMailboxSecret } from "./crypto.js";
import { sendMailboxEmail, SmtpDeliveryError } from "./smtp.js";

function textResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

const readSecurity = { securitySchemes: [{ type: "oauth2", scopes: ["mail:read"] }] };
const writeSecurity = { securitySchemes: [{ type: "oauth2", scopes: ["mail:write"] }] };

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
    "create_email_draft",
    { description: "Create an email draft and submit it for human approval. This never sends email.", inputSchema: { mailbox: z.string().email(), to: z.array(z.string().email()).min(1).max(100), cc: z.array(z.string().email()).max(100).default([]), bcc: z.array(z.string().email()).max(100).default([]), subject: z.string().min(1).max(400), body: z.string().min(1).max(500000) }, _meta: writeSecurity },
    async ({ mailbox, to, cc, bcc, subject, body }) => {
      if (!identity.scopes.includes("mail:write")) return textResult({ error: "mail_write_scope_required" });
      const rows = await database.query<any[]>(`SELECT m.id FROM mailboxes m JOIN mailbox_permissions p ON p.mailbox_id=m.id WHERE m.company_id=? AND m.address=? AND m.status='ACTIVE' AND p.user_id=? AND p.permission_key='mail:write' AND p.revoked_at IS NULL LIMIT 1`, [identity.companyId, mailbox, identity.userId]);
      if (!rows.length) return textResult({ error: "mailbox_write_access_denied" });
      const admins = await database.query<any[]>(`SELECT u.id FROM users u JOIN company_memberships cm ON cm.user_id=u.id JOIN roles r ON r.id=cm.role_id WHERE cm.company_id=? AND cm.status='ACTIVE' AND r.role_key='company_admin' AND u.id<>? ORDER BY u.id LIMIT 1`, [identity.companyId, identity.userId]);
      if (!admins.length) return textResult({ error: "independent_approver_required" });
      const draftId = randomUUID();
      const digest = createHash("sha256").update(JSON.stringify({ mailbox, to, cc, bcc, subject, body })).digest("hex");
      const bodyCiphertext = encryptMailboxSecret(config, { body });
      await database.transaction(async (connection) => {
        await connection.execute(`INSERT INTO email_drafts (id, company_id, owner_user_id, mailbox_id, version, status, to_json, cc_json, bcc_json, subject, body_ciphertext, body_digest, expires_at) VALUES (?, ?, ?, ?, 1, 'AWAITING_APPROVAL', ?, ?, ?, ?, ?, ?, DATE_ADD(CURRENT_TIMESTAMP(6), INTERVAL 24 HOUR))`, [draftId, identity.companyId, identity.userId, rows[0].id, JSON.stringify(to), JSON.stringify(cc), JSON.stringify(bcc), subject, bodyCiphertext, digest]);
        await connection.execute(`INSERT INTO email_approvals (id, draft_id, approver_user_id, draft_version, content_digest, token_hash, expires_at) VALUES (?, ?, ?, 1, ?, ?, DATE_ADD(CURRENT_TIMESTAMP(6), INTERVAL 15 MINUTE))`, [randomUUID(), draftId, admins[0].id, digest, createHash("sha256").update(randomUUID()).digest("hex")]);
      });
      return textResult({ draftId, status: "AWAITING_APPROVAL", approvalRequired: true, approver: "company_admin" });
    },
  );
  server.registerTool(
    "list_email_drafts",
    { description: "List this user's email drafts and approval status. Bodies are not returned.", inputSchema: {}, _meta: writeSecurity },
    async () => {
      if (!identity.scopes.includes("mail:write")) return textResult({ error: "mail_write_scope_required" });
      const rows = await database.query<any[]>(`SELECT id, mailbox_id, version, status, to_json, cc_json, bcc_json, subject, body_digest, expires_at, created_at, updated_at FROM email_drafts WHERE company_id=? AND owner_user_id=? ORDER BY updated_at DESC`, [identity.companyId, identity.userId]);
      return textResult({ drafts: rows });
    },
  );
  server.registerTool(
    "send_approved_email",
    { description: "Send an email only after a separate company administrator has approved the exact draft.", inputSchema: { draftId: z.string().uuid() }, _meta: writeSecurity },
    async ({ draftId }) => {
      if (!identity.scopes.includes("mail:write")) return textResult({ error: "mail_write_scope_required" });
      const rows = await database.query<any[]>(`SELECT d.*, m.address FROM email_drafts d JOIN mailboxes m ON m.id=d.mailbox_id JOIN mailbox_permissions p ON p.mailbox_id=d.mailbox_id AND p.user_id=? AND p.permission_key='mail:write' AND p.revoked_at IS NULL WHERE d.id=? AND d.company_id=? AND d.status='APPROVED' LIMIT 1`, [identity.userId, draftId, identity.companyId]);
      if (!rows.length) return textResult({ error: "draft_not_approved" });
      const claimed = await database.query<any>(`UPDATE email_drafts SET status='SENDING' WHERE id=? AND company_id=? AND status='APPROVED'`, [draftId, identity.companyId]);
      if (!claimed.affectedRows) return textResult({ error: "send_already_claimed" });
      const row = rows[0];
      const secret = decryptMailboxSecret<{ body: string }>(config, Buffer.from(row.body_ciphertext));
      const to = JSON.parse(row.to_json) as string[]; const cc = JSON.parse(row.cc_json) as string[]; const bcc = JSON.parse(row.bcc_json) as string[];
      try {
        const result = await sendMailboxEmail(database, config, row.mailbox_id, row.address, to, cc, bcc, row.subject, secret.body);
        await database.query(`UPDATE email_drafts SET status='SMTP_ACCEPTED' WHERE id=?`, [draftId]);
        await database.query(`INSERT INTO email_send_attempts (id,draft_id,idempotency_key,status,smtp_result_json,accepted_recipients_json,finished_at) VALUES (?,?,?,?,?,?,CURRENT_TIMESTAMP(6))`, [randomUUID(), draftId, row.body_digest, "SMTP_ACCEPTED", JSON.stringify({ protocol: "smtp" }), JSON.stringify(result.acceptedRecipients)]);
        return textResult({ draftId, status: "SMTP_ACCEPTED", acceptedRecipients: result.acceptedRecipients });
      } catch (error) {
        const uncertain = error instanceof SmtpDeliveryError && error.uncertain;
        await database.query(`UPDATE email_drafts SET status=? WHERE id=?`, [uncertain ? "DELIVERY_UNCERTAIN" : "SMTP_FAILED", draftId]);
        await database.query(`INSERT INTO email_send_attempts (id,draft_id,idempotency_key,status,smtp_result_json,finished_at) VALUES (?,?,?,?,?,CURRENT_TIMESTAMP(6))`, [randomUUID(), draftId, row.body_digest, uncertain ? "DELIVERY_UNCERTAIN" : "SMTP_FAILED", JSON.stringify({ error: error instanceof Error ? error.message : "smtp_failed" })]);
        return textResult({ draftId, status: uncertain ? "DELIVERY_UNCERTAIN" : "SMTP_FAILED", retry: false });
      }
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
