import { ImapFlow } from "imapflow";
import type { Database } from "./db.js";
import type { Identity } from "./auth.js";
import type { Config } from "./config.js";
import { decryptMailboxSecret } from "./crypto.js";

type MailboxRow = {
  id: string;
  address: string;
  imap_host: string;
  imap_port: number;
  ciphertext: Buffer;
};

type MailSecret = { username: string; password: string };

async function authorizedMailbox(database: Database, identity: Identity, address: string): Promise<MailboxRow> {
  const rows = await database.query<any[]>(
    `SELECT m.id, m.address, m.imap_host, m.imap_port, c.ciphertext
       FROM mailboxes m
       JOIN mailbox_permissions p ON p.mailbox_id = m.id
       JOIN mailbox_credentials c ON c.mailbox_id = m.id
      WHERE m.company_id = ? AND m.address = ? AND m.status = 'ACTIVE'
        AND p.user_id = ? AND p.permission_key = 'mail:read' AND p.revoked_at IS NULL
      LIMIT 1`,
    [identity.companyId, address, identity.userId],
  );
  if (rows.length === 0) throw new Error("mailbox_access_denied");
  return rows[0] as MailboxRow;
}

async function withMailbox<T>(
  database: Database,
  config: Config,
  identity: Identity,
  address: string,
  work: (client: ImapFlow) => Promise<T>,
): Promise<T> {
  const mailbox = await authorizedMailbox(database, identity, address);
  const secret = decryptMailboxSecret<MailSecret>(config, Buffer.from(mailbox.ciphertext));
  const client = new ImapFlow({
    host: mailbox.imap_host,
    port: mailbox.imap_port,
    secure: true,
    auth: { user: secret.username, pass: secret.password },
    logger: false,
  });
  try {
    await client.connect();
    return await work(client);
  } finally {
    await client.logout().catch(() => undefined);
  }
}

export function listFolders(database: Database, config: Config, identity: Identity, address: string) {
  return withMailbox(database, config, identity, address, async (client) => {
    const folders = await client.list();
    return folders.map((folder) => ({ name: folder.path, delimiter: folder.delimiter, flags: folder.flags }));
  });
}

export function searchMessages(
  database: Database,
  config: Config,
  identity: Identity,
  address: string,
  folder: string,
  query: string,
  limit = 50,
) {
  return withMailbox(database, config, identity, address, async (client) => {
    const lock = await client.getMailboxLock(folder, { readOnly: true });
    try {
      const found = await client.search({ all: true }, { uid: true });
      const uids = Array.isArray(found) ? found : [];
      const results: Array<Record<string, unknown> & { sortDate: number }> = [];
      for await (const message of client.fetch(uids, { envelope: true, flags: true, internalDate: true }, { uid: true })) {
        const envelope = message.envelope ?? {};
        const text = JSON.stringify(envelope).toLowerCase();
        if (query && !text.includes(query.toLowerCase())) continue;
        const rawDate = message.internalDate ?? envelope.date ?? null;
        const dateValue = rawDate instanceof Date ? rawDate : typeof rawDate === "string" ? new Date(rawDate) : null;
        results.push({
          mailbox: address,
          folder,
          ref: String(message.uid),
          sender: envelope.from?.[0]?.address ?? "",
          to: envelope.to?.map((item: any) => item.address).filter(Boolean) ?? [],
          subject: envelope.subject ?? "",
          date: dateValue?.toISOString() ?? null,
          unread: !(message.flags ?? new Set()).has("\\Seen"),
          sortDate: dateValue?.getTime() ?? 0,
        });
      }
      results.sort((left, right) => right.sortDate - left.sortDate);
      return results.slice(0, limit).map(({ sortDate: _sortDate, ...result }) => result);
    } finally {
      lock.release();
    }
  });
}

export function readMessage(
  database: Database,
  config: Config,
  identity: Identity,
  address: string,
  folder: string,
  ref: string,
) {
  return withMailbox(database, config, identity, address, async (client) => {
    const lock = await client.getMailboxLock(folder, { readOnly: true });
    try {
      const message = await client.fetchOne(ref, { envelope: true, source: true, flags: true, internalDate: true }, { uid: true });
      if (!message) throw new Error("message_not_found");
      const source = Buffer.isBuffer(message.source) ? message.source.toString("utf8") : String(message.source ?? "");
      return {
        mailbox: address,
        folder,
        ref,
        sender: message.envelope?.from?.[0]?.address ?? "",
        to: message.envelope?.to?.map((item: any) => item.address).filter(Boolean) ?? [],
        subject: message.envelope?.subject ?? "",
        date: message.envelope?.date?.toISOString?.() ?? null,
        body: source.slice(0, 200_000),
        truncated: source.length > 200_000,
      };
    } finally {
      lock.release();
    }
  });
}
