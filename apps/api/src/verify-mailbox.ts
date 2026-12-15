import dotenv from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ImapFlow } from "imapflow";
import { createDatabase } from "./db.js";
import { getConfig } from "./config.js";
import { decryptMailboxSecret } from "./crypto.js";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../");
dotenv.config({ path: resolve(projectRoot, ".env") });

type Secret = { username: string; password: string };
const address = process.argv.find((arg) => arg.startsWith("--address="))?.slice(10);
if (!address) throw new Error("usage: verify-mailbox --address=mailbox@example.com");

const config = getConfig();
if (!config.DATABASE_URL) throw new Error("database_not_configured");
const database = createDatabase(config.DATABASE_URL);
let client: ImapFlow | undefined;
let mailboxId: string | undefined;

try {
  const rows = await database.query<any[]>(
    `SELECT m.id, m.imap_host, m.imap_port, c.ciphertext
       FROM mailboxes m JOIN mailbox_credentials c ON c.mailbox_id = m.id
      WHERE m.address = ? LIMIT 1`,
    [address],
  );
  if (rows.length === 0) throw new Error("mailbox_or_credentials_not_found");
  mailboxId = rows[0].id;
  const secret = decryptMailboxSecret<Secret>(config, Buffer.from(rows[0].ciphertext));
  client = new ImapFlow({
    host: rows[0].imap_host,
    port: rows[0].imap_port,
    secure: true,
    auth: { user: secret.username, pass: secret.password },
    logger: false,
  });
  await client.connect();
  const folders = await client.list();
  const lock = await client.getMailboxLock("INBOX", { readOnly: true });
  let inbox: { messages?: number; unseen?: number } = {};
  try {
    inbox = await client.status("INBOX", { messages: true, unseen: true });
  } finally {
    lock.release();
  }
  await database.query("UPDATE mailboxes SET status = 'ACTIVE' WHERE id = ?", [rows[0].id]);
  console.log(`IMAP verified: ${address}`);
  console.log(`Folders: ${folders.length}`);
  console.log(`INBOX messages: ${inbox.messages ?? 0}`);
  console.log(`INBOX unread: ${inbox.unseen ?? 0}`);
  console.log("Mode: read-only IMAP; SMTP was not contacted");
} catch (error) {
  if (mailboxId) await database.query("UPDATE mailboxes SET status = 'ERROR' WHERE id = ?", [mailboxId]);
  console.error(`IMAP verification failed: ${error instanceof Error ? error.message : "unknown_error"}`);
  process.exitCode = 1;
} finally {
  if (client) await client.logout().catch(() => undefined);
  await database.close();
}

