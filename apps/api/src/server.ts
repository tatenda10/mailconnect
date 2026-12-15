import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { getConfig, type Config } from "./config.js";
import { requireBearerOnly, requireIdentity } from "./auth.js";
import { createDatabase, type Database } from "./db.js";
import { handleMcpRequest } from "./mcp.js";
import { encryptMailboxSecret } from "./crypto.js";
import { decryptMailboxSecret } from "./crypto.js";
import { ImapFlow } from "imapflow";

const mailboxInput = z.object({
  label: z.string().min(1).max(160),
  address: z.string().email().max(320),
  providerKey: z.string().min(1).max(80),
  imapHost: z.string().min(1).max(255),
  imapPort: z.number().int().min(1).max(65535),
  smtpHost: z.string().min(1).max(255),
  smtpPort: z.number().int().min(1).max(65535),
  securityMode: z.string().min(1).max(30),
  password: z.string().min(1).max(1000),
});

const credentialInput = z.object({ password: z.string().min(1).max(1000) });

const grantInput = z.object({
  email: z.string().email(),
  permissionKey: z.enum(["mail:read", "mail:write"]).default("mail:read"),
});

const invitationInput = z.object({ email: z.string().email(), roleKey: z.string().min(1).max(80).default("employee") });
const invitationAcceptInput = z.object({ inviteToken: z.string().min(20) });

const draftInput = z.object({
  mailboxId: z.string().uuid(),
  to: z.array(z.string().email()).min(1).max(100),
  cc: z.array(z.string().email()).max(100).default([]),
  bcc: z.array(z.string().email()).max(100).default([]),
  subject: z.string().min(1).max(400),
  body: z.string().min(1).max(500_000),
});

async function requireCompanyAdmin(database: Database | undefined, identity: Express.Request["identity"]) {
  if (!database || !identity) return false;
  const rows = await database.query<any[]>(
    `SELECT 1 FROM company_memberships cm JOIN roles r ON r.id = cm.role_id
      WHERE cm.company_id = ? AND cm.user_id = ? AND cm.status = 'ACTIVE' AND r.role_key = 'company_admin' LIMIT 1`,
    [identity.companyId, identity.userId],
  );
  return rows.length > 0;
}

async function audit(database: Database, identity: Express.Request["identity"], action: string, targetType: string, targetId: string | null, metadata: unknown = {}) {
  if (!identity) return;
  await database.query(
    `INSERT INTO audit_logs (id, company_id, user_id, action, target_type, target_id, metadata_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [randomUUID(), identity.companyId, identity.userId, action, targetType, targetId, JSON.stringify(metadata)],
  );
}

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

  const authenticated = requireIdentity(config, database);
  const bearerOnly = requireBearerOnly(config);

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

  app.get("/api/v1/admin/mailboxes", authenticated, async (request, response) => {
    if (!(await requireCompanyAdmin(database, request.identity))) return response.status(403).json({ error: "forbidden" });
    const rows = await database!.query<any[]>(
      `SELECT m.id, m.label, m.address, m.provider_key, m.imap_host, m.imap_port,
              m.smtp_host, m.smtp_port, m.security_mode, m.status, m.created_at,
              COUNT(p.id) AS grant_count
         FROM mailboxes m LEFT JOIN mailbox_permissions p ON p.mailbox_id = m.id AND p.revoked_at IS NULL
        WHERE m.company_id = ? GROUP BY m.id ORDER BY m.address`,
      [request.identity!.companyId],
    );
    return response.json({ mailboxes: rows });
  });

  app.post("/api/v1/admin/mailboxes", authenticated, async (request, response) => {
    if (!(await requireCompanyAdmin(database, request.identity))) return response.status(403).json({ error: "forbidden" });
    const parsed = mailboxInput.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: "invalid_mailbox", details: parsed.error.flatten() });
    const value = parsed.data;
    const id = randomUUID();
    const ciphertext = encryptMailboxSecret(config, { username: value.address, password: value.password });
    await database!.transaction(async (connection) => {
      await connection.execute(
        `INSERT INTO mailboxes (id, company_id, label, address, provider_key, imap_host, imap_port, smtp_host, smtp_port, security_mode, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`,
        [id, request.identity!.companyId, value.label, value.address, value.providerKey, value.imapHost, value.imapPort, value.smtpHost, value.smtpPort, value.securityMode],
      );
      await connection.execute(
        `INSERT INTO mailbox_credentials (id, mailbox_id, ciphertext, key_version) VALUES (?, ?, ?, 'v1')`,
        [randomUUID(), id, ciphertext],
      );
    });
    await audit(database!, request.identity, "mailbox.created", "mailbox", id, { address: value.address, provider: value.providerKey });
    return response.status(201).json({ id, address: value.address, status: "PENDING" });
  });

  app.post("/api/v1/admin/mailboxes/:id/credentials", authenticated, async (request, response) => {
    if (!(await requireCompanyAdmin(database, request.identity))) return response.status(403).json({ error: "forbidden" });
    const parsed = credentialInput.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: "invalid_credentials" });
    const mailbox = await database!.query<any[]>("SELECT id, address FROM mailboxes WHERE id = ? AND company_id = ? LIMIT 1", [request.params.id, request.identity!.companyId]);
    if (!mailbox.length) return response.status(404).json({ error: "mailbox_not_found" });
    const ciphertext = encryptMailboxSecret(config, { username: mailbox[0].address, password: parsed.data.password });
    await database!.query(
      `INSERT INTO mailbox_credentials (id, mailbox_id, ciphertext, key_version)
       VALUES (?, ?, ?, 'v1')
       ON DUPLICATE KEY UPDATE ciphertext = VALUES(ciphertext), key_version = VALUES(key_version), rotated_at = CURRENT_TIMESTAMP(6)`,
      [randomUUID(), request.params.id, ciphertext],
    );
    await database!.query("UPDATE mailboxes SET status = 'PENDING' WHERE id = ? AND company_id = ?", [request.params.id, request.identity!.companyId]);
    await audit(database!, request.identity, "mailbox.credentials_rotated", "mailbox", request.params.id);
    return response.json({ id: request.params.id, status: "PENDING" });
  });

  app.post("/api/v1/admin/mailboxes/:id/verify", authenticated, async (request, response) => {
    if (!(await requireCompanyAdmin(database, request.identity))) return response.status(403).json({ error: "forbidden" });
    const rows = await database!.query<any[]>(
      `SELECT m.id, m.address, m.imap_host, m.imap_port, c.ciphertext
         FROM mailboxes m JOIN mailbox_credentials c ON c.mailbox_id = m.id
        WHERE m.id = ? AND m.company_id = ? LIMIT 1`,
      [request.params.id, request.identity!.companyId],
    );
    if (!rows.length) return response.status(404).json({ error: "mailbox_or_credentials_not_found" });
    const secret = decryptMailboxSecret<{ username: string; password: string }>(config, Buffer.from(rows[0].ciphertext));
    const client = new ImapFlow({ host: rows[0].imap_host, port: rows[0].imap_port, secure: true, auth: { user: secret.username, pass: secret.password }, logger: false });
    try {
      await client.connect();
      await client.list();
      const lock = await client.getMailboxLock("INBOX", { readOnly: true });
      try { await client.status("INBOX", { messages: true, unseen: true }); } finally { lock.release(); }
      await database!.query("UPDATE mailboxes SET status = 'ACTIVE' WHERE id = ? AND company_id = ?", [request.params.id, request.identity!.companyId]);
      await audit(database!, request.identity, "mailbox.verified", "mailbox", request.params.id, { address: rows[0].address });
      return response.json({ id: request.params.id, address: rows[0].address, status: "ACTIVE", protocol: "IMAP read-only" });
    } catch {
      await database!.query("UPDATE mailboxes SET status = 'ERROR' WHERE id = ? AND company_id = ?", [request.params.id, request.identity!.companyId]);
      return response.status(400).json({ error: "imap_verification_failed" });
    } finally {
      await client.logout().catch(() => undefined);
    }
  });

  app.get("/api/v1/admin/users", authenticated, async (request, response) => {
    if (!(await requireCompanyAdmin(database, request.identity))) return response.status(403).json({ error: "forbidden" });
    const rows = await database!.query<any[]>(
      `SELECT u.id, u.email, r.role_key, cm.status,
              GROUP_CONCAT(CONCAT(mp.mailbox_id, ':', mp.permission_key) SEPARATOR ',') AS grants_json
         FROM users u JOIN company_memberships cm ON cm.user_id = u.id
         JOIN roles r ON r.id = cm.role_id
         LEFT JOIN mailbox_permissions mp ON mp.user_id = u.id AND mp.revoked_at IS NULL
        WHERE cm.company_id = ? GROUP BY u.id, u.email, r.role_key, cm.status ORDER BY u.email`,
      [request.identity!.companyId],
    );
    return response.json({ users: rows });
  });

  app.post("/api/v1/admin/users/:userId/revoke", authenticated, async (request, response) => {
    if (!(await requireCompanyAdmin(database, request.identity))) return response.status(403).json({ error: "forbidden" });
    const result = await database!.query<any>(
      `UPDATE company_memberships cm
          SET cm.status = 'REVOKED'
        WHERE cm.company_id = ? AND cm.user_id = ? AND cm.status <> 'REVOKED'`,
      [request.identity!.companyId, request.params.userId],
    );
    if (!result.affectedRows) return response.status(404).json({ error: "user_membership_not_found" });
    await database!.query(
      `UPDATE mailbox_permissions p JOIN mailboxes m ON m.id = p.mailbox_id
          SET p.revoked_at = CURRENT_TIMESTAMP(6)
        WHERE p.user_id = ? AND m.company_id = ? AND p.revoked_at IS NULL`,
      [request.params.userId, request.identity!.companyId],
    );
    await audit(database!, request.identity, "user.revoked", "user", request.params.userId);
    return response.json({ userId: request.params.userId, status: "REVOKED" });
  });

  app.post("/api/v1/admin/mailboxes/:id/disable", authenticated, async (request, response) => {
    if (!(await requireCompanyAdmin(database, request.identity))) return response.status(403).json({ error: "forbidden" });
    const result = await database!.query<any>("UPDATE mailboxes SET status = 'DISABLED' WHERE id = ? AND company_id = ?", [request.params.id, request.identity!.companyId]);
    if (!result.affectedRows) return response.status(404).json({ error: "mailbox_not_found" });
    await audit(database!, request.identity, "mailbox.disabled", "mailbox", request.params.id);
    return response.json({ id: request.params.id, status: "DISABLED" });
  });

  app.delete("/api/v1/admin/mailboxes/:id", authenticated, async (request, response) => {
    if (!(await requireCompanyAdmin(database, request.identity))) return response.status(403).json({ error: "forbidden" });
    const mailbox = await database!.query<any[]>("SELECT id, address FROM mailboxes WHERE id = ? AND company_id = ? LIMIT 1", [request.params.id, request.identity!.companyId]);
    if (!mailbox.length) return response.status(404).json({ error: "mailbox_not_found" });
    await audit(database!, request.identity, "mailbox.deleted", "mailbox", request.params.id, { address: mailbox[0].address });
    await database!.query("DELETE FROM mailboxes WHERE id = ? AND company_id = ?", [request.params.id, request.identity!.companyId]);
    return response.status(204).send();
  });

  app.post("/api/v1/admin/mailboxes/:id/grants", authenticated, async (request, response) => {
    if (!(await requireCompanyAdmin(database, request.identity))) return response.status(403).json({ error: "forbidden" });
    const parsed = grantInput.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: "invalid_grant", details: parsed.error.flatten() });
    const mailbox = await database!.query<any[]>("SELECT id FROM mailboxes WHERE id = ? AND company_id = ? LIMIT 1", [request.params.id, request.identity!.companyId]);
    const user = await database!.query<any[]>("SELECT u.id FROM users u JOIN company_memberships cm ON cm.user_id = u.id WHERE u.email = ? AND cm.company_id = ? AND cm.status = 'ACTIVE' LIMIT 1", [parsed.data.email, request.identity!.companyId]);
    if (!mailbox.length || !user.length) return response.status(404).json({ error: "mailbox_or_user_not_found" });
    await database!.query(
      `INSERT INTO mailbox_permissions (id, mailbox_id, user_id, permission_key, granted_by)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE revoked_at = NULL, granted_by = VALUES(granted_by)`,
      [randomUUID(), request.params.id, user[0].id, parsed.data.permissionKey, request.identity!.userId],
    );
    await audit(database!, request.identity, "mailbox.grant_created", "mailbox", request.params.id, { email: parsed.data.email, permission: parsed.data.permissionKey });
    return response.status(201).json({ mailboxId: request.params.id, email: parsed.data.email, permissionKey: parsed.data.permissionKey });
  });

  app.delete("/api/v1/admin/mailboxes/:id/grants/:userId/:permissionKey", authenticated, async (request, response) => {
    if (!(await requireCompanyAdmin(database, request.identity))) return response.status(403).json({ error: "forbidden" });
    const result = await database!.query<any>(
      `UPDATE mailbox_permissions p JOIN mailboxes m ON m.id = p.mailbox_id SET p.revoked_at = CURRENT_TIMESTAMP(6)
       WHERE p.mailbox_id = ? AND p.user_id = ? AND p.permission_key = ? AND m.company_id = ?`,
      [request.params.id, request.params.userId, request.params.permissionKey, request.identity!.companyId],
    );
    if (!result.affectedRows) return response.status(404).json({ error: "grant_not_found" });
    await audit(database!, request.identity, "mailbox.grant_revoked", "mailbox", request.params.id, { userId: request.params.userId, permission: request.params.permissionKey });
    return response.status(204).send();
  });

  app.post("/api/v1/admin/invitations", authenticated, async (request, response) => {
    if (!(await requireCompanyAdmin(database, request.identity))) return response.status(403).json({ error: "forbidden" });
    const parsed = invitationInput.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: "invalid_invitation", details: parsed.error.flatten() });
    const role = await database!.query<any[]>("SELECT id FROM roles WHERE role_key = ? LIMIT 1", [parsed.data.roleKey]);
    if (!role.length) return response.status(400).json({ error: "unknown_role" });
    const rawToken = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(rawToken).digest("hex");
    const id = randomUUID();
    await database!.query(
      `INSERT INTO invitations (id, company_id, email, role_id, token_hash, expires_at)
       VALUES (?, ?, ?, ?, ?, DATE_ADD(CURRENT_TIMESTAMP(6), INTERVAL 7 DAY))`,
      [id, request.identity!.companyId, parsed.data.email, role[0].id, tokenHash],
    );
    await audit(database!, request.identity, "invitation.created", "invitation", id, { email: parsed.data.email, role: parsed.data.roleKey });
    return response.status(201).json({ id, email: parsed.data.email, expiresInDays: 7, inviteToken: rawToken });
  });

  app.post("/api/v1/invitations/accept", bearerOnly, async (request, response) => {
    const parsed = invitationAcceptInput.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: "invite_token_required" });
    const identity = request.identity;
    if (!identity?.email) return response.status(400).json({ error: "email_claim_missing" });
    const email = identity.email;
    const tokenHash = createHash("sha256").update(parsed.data.inviteToken).digest("hex");
    const invitations = await database!.query<any[]>(
      `SELECT i.id, i.company_id, i.email, i.role_id FROM invitations i
        WHERE i.token_hash = ? AND i.accepted_at IS NULL AND i.expires_at > CURRENT_TIMESTAMP(6) LIMIT 1`,
      [tokenHash],
    );
    if (!invitations.length || invitations[0].email.toLowerCase() !== email.toLowerCase() || invitations[0].company_id !== identity.companyId) {
      return response.status(403).json({ error: "invitation_invalid_or_email_mismatch" });
    }
    const userId = randomUUID();
    await database!.transaction(async (connection) => {
      await connection.execute(
        `INSERT INTO users (id, email, status, email_verified_at) VALUES (?, ?, 'ACTIVE', CURRENT_TIMESTAMP(6))
         ON DUPLICATE KEY UPDATE status = 'ACTIVE', email_verified_at = COALESCE(email_verified_at, CURRENT_TIMESTAMP(6))`,
        [userId, email],
      );
      const [rows] = await connection.execute<any[]>("SELECT id FROM users WHERE email = ? LIMIT 1", [email]);
      const actualUserId = rows[0].id;
      await connection.execute(
        `INSERT INTO company_memberships (id, company_id, user_id, role_id, status) VALUES (?, ?, ?, ?, 'ACTIVE')
         ON DUPLICATE KEY UPDATE role_id = VALUES(role_id), status = 'ACTIVE'`,
        [randomUUID(), invitations[0].company_id, actualUserId, invitations[0].role_id],
      );
      await connection.execute("UPDATE invitations SET accepted_at = CURRENT_TIMESTAMP(6) WHERE id = ? AND accepted_at IS NULL", [invitations[0].id]);
      request.identity = { ...identity, userId: actualUserId, companyId: invitations[0].company_id };
    });
    const acceptedIdentity = request.identity!;
    await audit(database!, acceptedIdentity, "invitation.accepted", "invitation", invitations[0].id, { email });
    return response.json({ accepted: true, companyId: acceptedIdentity.companyId, userId: acceptedIdentity.userId });
  });

  app.get("/api/v1/drafts", authenticated, async (request, response) => {
    if (!request.identity?.scopes.includes("mail:write")) return response.status(403).json({ error: "mail_write_scope_required" });
    const rows = await database!.query<any[]>(
      `SELECT id, mailbox_id, version, status, to_json, cc_json, bcc_json, subject, body_digest, expires_at, created_at, updated_at
         FROM email_drafts WHERE company_id = ? AND owner_user_id = ? ORDER BY updated_at DESC`,
      [request.identity.companyId, request.identity.userId],
    );
    return response.json({ drafts: rows });
  });

  app.get("/api/v1/drafts/:id", authenticated, async (request, response) => {
    if (!request.identity?.scopes.includes("mail:write")) return response.status(403).json({ error: "mail_write_scope_required" });
    const rows = await database!.query<any[]>(
      `SELECT d.id, m.address AS mailbox, d.status, d.to_json, d.cc_json, d.bcc_json, d.subject, d.body_ciphertext, d.body_digest, d.expires_at
         FROM email_drafts d JOIN mailboxes m ON m.id=d.mailbox_id
        WHERE d.id=? AND d.company_id=? AND d.owner_user_id=? LIMIT 1`,
      [request.params.id, request.identity.companyId, request.identity.userId],
    );
    if (!rows.length) return response.status(404).json({ error: "draft_not_found" });
    const body = decryptMailboxSecret<{ body: string }>(config, Buffer.from(rows[0].body_ciphertext)).body;
    return response.json({ id: rows[0].id, mailbox: rows[0].mailbox, status: rows[0].status, to: JSON.parse(rows[0].to_json), cc: JSON.parse(rows[0].cc_json), bcc: JSON.parse(rows[0].bcc_json), subject: rows[0].subject, body, bodyDigest: rows[0].body_digest, expiresAt: rows[0].expires_at });
  });

  app.get("/api/v1/admin/drafts", authenticated, async (request, response) => {
    if (!(await requireCompanyAdmin(database, request.identity))) return response.status(403).json({ error: "forbidden" });
    const rows = await database!.query<any[]>(
      `SELECT d.id, d.owner_user_id, u.email AS owner_email, m.address AS mailbox, d.version, d.status,
              d.to_json, d.cc_json, d.bcc_json, d.subject, d.body_digest, d.expires_at, d.created_at, d.updated_at
         FROM email_drafts d JOIN users u ON u.id=d.owner_user_id JOIN mailboxes m ON m.id=d.mailbox_id
        WHERE d.company_id=? ORDER BY d.updated_at DESC`,
      [request.identity!.companyId],
    );
    return response.json({ drafts: rows });
  });

  app.get("/api/v1/admin/drafts/:id", authenticated, async (request, response) => {
    if (!(await requireCompanyAdmin(database, request.identity))) return response.status(403).json({ error: "forbidden" });
    const rows = await database!.query<any[]>(
      `SELECT d.id, d.owner_user_id, u.email AS owner_email, m.address AS mailbox, d.version, d.status,
              d.to_json, d.cc_json, d.bcc_json, d.subject, d.body_ciphertext, d.body_digest, d.expires_at
         FROM email_drafts d JOIN users u ON u.id=d.owner_user_id JOIN mailboxes m ON m.id=d.mailbox_id
        WHERE d.id=? AND d.company_id=? LIMIT 1`,
      [request.params.id, request.identity!.companyId],
    );
    if (!rows.length) return response.status(404).json({ error: "draft_not_found" });
    const body = decryptMailboxSecret<{ body: string }>(config, Buffer.from(rows[0].body_ciphertext)).body;
    return response.json({ id: rows[0].id, owner_email: rows[0].owner_email, mailbox: rows[0].mailbox, status: rows[0].status, to: JSON.parse(rows[0].to_json), cc: JSON.parse(rows[0].cc_json), bcc: JSON.parse(rows[0].bcc_json), subject: rows[0].subject, body, bodyDigest: rows[0].body_digest, expiresAt: rows[0].expires_at });
  });

  app.post("/api/v1/drafts", authenticated, async (request, response) => {
    if (!request.identity?.scopes.includes("mail:write")) return response.status(403).json({ error: "mail_write_scope_required" });
    const parsed = draftInput.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: "invalid_draft", details: parsed.error.flatten() });
    const value = parsed.data;
    const grant = await database!.query<any[]>(
      `SELECT 1 FROM mailbox_permissions p JOIN mailboxes m ON m.id = p.mailbox_id
        WHERE p.mailbox_id = ? AND p.user_id = ? AND m.company_id = ? AND p.permission_key = 'mail:write' AND p.revoked_at IS NULL AND m.status = 'ACTIVE' LIMIT 1`,
      [value.mailboxId, request.identity.userId, request.identity.companyId],
    );
    if (!grant.length) return response.status(403).json({ error: "mailbox_write_access_denied" });
    const id = randomUUID();
    const bodyCiphertext = encryptMailboxSecret(config, { body: value.body });
    const digest = createHash("sha256").update(JSON.stringify({ mailboxId: value.mailboxId, to: value.to, cc: value.cc, bcc: value.bcc, subject: value.subject, body: value.body })).digest("hex");
    await database!.query(
      `INSERT INTO email_drafts (id, company_id, owner_user_id, mailbox_id, version, status, to_json, cc_json, bcc_json, subject, body_ciphertext, body_digest, expires_at)
       VALUES (?, ?, ?, ?, 1, 'DRAFT', ?, ?, ?, ?, ?, ?, DATE_ADD(CURRENT_TIMESTAMP(6), INTERVAL 24 HOUR))`,
      [id, request.identity.companyId, request.identity.userId, value.mailboxId, JSON.stringify(value.to), JSON.stringify(value.cc), JSON.stringify(value.bcc), value.subject, bodyCiphertext, digest],
    );
    await audit(database!, request.identity, "draft.created", "draft", id, { mailboxId: value.mailboxId, recipients: value.to.length });
    return response.status(201).json({ id, status: "DRAFT", version: 1, bodyDigest: digest });
  });

  app.post("/api/v1/drafts/:id/request-approval", authenticated, async (request, response) => {
    if (!request.identity?.scopes.includes("mail:write")) return response.status(403).json({ error: "mail_write_scope_required" });
    const drafts = await database!.query<any[]>("SELECT id, version, status, body_digest FROM email_drafts WHERE id = ? AND company_id = ? AND owner_user_id = ? LIMIT 1", [request.params.id, request.identity.companyId, request.identity.userId]);
    if (!drafts.length || drafts[0].status !== "DRAFT") return response.status(404).json({ error: "draft_not_available" });
    const tokenHash = createHash("sha256").update(randomUUID()).digest("hex");
    const approvalId = randomUUID();
    await database!.transaction(async (connection) => {
      await connection.execute("UPDATE email_drafts SET status = 'AWAITING_APPROVAL' WHERE id = ? AND status = 'DRAFT'", [request.params.id]);
      await connection.execute("INSERT INTO email_approvals (id, draft_id, approver_user_id, draft_version, content_digest, token_hash, expires_at) VALUES (?, ?, ?, ?, ?, ?, DATE_ADD(CURRENT_TIMESTAMP(6), INTERVAL 15 MINUTE))", [approvalId, request.params.id, request.identity!.userId, drafts[0].version, drafts[0].body_digest, tokenHash]);
    });
    await audit(database!, request.identity, "draft.approval_requested", "draft", request.params.id);
    return response.json({ draftId: request.params.id, approvalId, status: "AWAITING_APPROVAL", approver: "mailbox_owner", expiresInMinutes: 15 });
  });

  app.post("/api/v1/drafts/:id/approve-self", authenticated, async (request, response) => {
    if (!request.identity?.scopes.includes("mail:write")) return response.status(403).json({ error: "mail_write_scope_required" });
    const result = await database!.query<any>(
      `UPDATE email_approvals a JOIN email_drafts d ON d.id=a.draft_id
          SET a.status='USED', a.used_at=CURRENT_TIMESTAMP(6), d.status='APPROVED'
        WHERE a.draft_id=? AND a.approver_user_id=? AND a.status='PENDING' AND a.expires_at>CURRENT_TIMESTAMP(6)
          AND d.company_id=? AND d.owner_user_id=? AND d.status='AWAITING_APPROVAL' AND a.draft_version=d.version AND a.content_digest=d.body_digest`,
      [request.params.id, request.identity.userId, request.identity.companyId, request.identity.userId],
    );
    if (!result.affectedRows) return response.status(409).json({ error: "approval_invalid_expired_used_or_not_owner" });
    await audit(database!, request.identity, "draft.owner_approved", "draft", request.params.id);
    return response.json({ draftId: request.params.id, status: "APPROVED" });
  });

  app.post("/api/v1/admin/drafts/:id/approve", authenticated, async (request, response) => {
    if (!(await requireCompanyAdmin(database, request.identity))) return response.status(403).json({ error: "forbidden" });
    const result = await database!.query<any>(
      `UPDATE email_approvals a JOIN email_drafts d ON d.id=a.draft_id
          SET a.status='USED', a.used_at=CURRENT_TIMESTAMP(6), d.status='APPROVED'
        WHERE a.draft_id=? AND a.approver_user_id=? AND a.status='PENDING' AND a.expires_at>CURRENT_TIMESTAMP(6)
          AND d.company_id=? AND d.owner_user_id<>? AND d.status='AWAITING_APPROVAL' AND a.draft_version=d.version AND a.content_digest=d.body_digest`,
      [request.params.id, request.identity!.userId, request.identity!.companyId, request.identity!.userId],
    );
    if (!result.affectedRows) return response.status(409).json({ error: "approval_invalid_expired_used_or_not_assigned" });
    await audit(database!, request.identity, "draft.approved", "draft", request.params.id);
    return response.json({ draftId: request.params.id, status: "APPROVED" });
  });

  app.post("/api/v1/drafts/:id/approve", authenticated, async (request, response) => {
    if (!request.identity?.scopes.includes("mail:write")) return response.status(403).json({ error: "mail_write_scope_required" });
    const token = z.object({ approvalToken: z.string().min(20) }).safeParse(request.body);
    if (!token.success) return response.status(400).json({ error: "approval_token_required" });
    const tokenHash = createHash("sha256").update(token.data.approvalToken).digest("hex");
    const result = await database!.query<any>(
      `UPDATE email_approvals a JOIN email_drafts d ON d.id = a.draft_id
          SET a.status = 'USED', a.used_at = CURRENT_TIMESTAMP(6), d.status = 'APPROVED'
        WHERE a.draft_id = ? AND a.token_hash = ? AND a.status = 'PENDING' AND a.expires_at > CURRENT_TIMESTAMP(6)
          AND d.company_id = ? AND d.owner_user_id = ? AND d.status = 'AWAITING_APPROVAL'`,
      [request.params.id, tokenHash, request.identity.companyId, request.identity.userId],
    );
    if (!result.affectedRows) return response.status(409).json({ error: "approval_invalid_expired_or_used" });
    await audit(database!, request.identity, "draft.approved", "draft", request.params.id);
    return response.json({ draftId: request.params.id, status: "APPROVED", sending: "disabled_until_smtp_executor_review" });
  });

  app.post("/api/v1/drafts/:id/send", authenticated, async (_request, response) => response.status(501).json({ error: "smtp_sending_disabled", message: "SMTP sending remains disabled until the final approval and delivery review is complete." }));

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
