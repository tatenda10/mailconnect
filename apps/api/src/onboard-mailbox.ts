import dotenv from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { randomUUID } from "node:crypto";
import { createDatabase } from "./db.js";
import { getConfig } from "./config.js";
import { encryptMailboxSecret } from "./crypto.js";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../");
dotenv.config({ path: resolve(projectRoot, ".env") });

async function readSecret(prompt: string): Promise<string> {
  if (!input.isTTY || !output.isTTY) throw new Error("interactive_tty_required");
  output.write(prompt);
  input.setRawMode(true);
  input.resume();
  return await new Promise((resolve, reject) => {
    let value = "";
    const onData = (chunk: Buffer) => {
      for (const byte of chunk) {
        if (byte === 13 || byte === 10) {
          input.setRawMode(false);
          input.pause();
          input.off("data", onData);
          output.write("\n");
          resolve(value);
          return;
        }
        if (byte === 3) {
          input.setRawMode(false);
          input.pause();
          input.off("data", onData);
          reject(new Error("cancelled"));
          return;
        }
        if (byte === 127) value = value.slice(0, -1);
        else value += String.fromCharCode(byte);
      }
    };
    input.on("data", onData);
  });
}

const address = process.argv.find((arg) => arg.startsWith("--address="))?.slice(10);
if (!address) throw new Error("usage: onboard-mailbox --address=mailbox@example.com");

const config = getConfig();
if (!config.DATABASE_URL) throw new Error("database_not_configured");
const username = address;
const password = await readSecret(`Password for ${username} (hidden): `);
const database = createDatabase(config.DATABASE_URL);

try {
  const rows = await database.query<any[]>("SELECT id FROM mailboxes WHERE address = ? LIMIT 1", [address]);
  if (rows.length === 0) throw new Error("mailbox_not_found");
  const ciphertext = encryptMailboxSecret(config, { username, password });
  await database.query(
    `INSERT INTO mailbox_credentials (id, mailbox_id, ciphertext, key_version)
     VALUES (?, ?, ?, 'v1')
     ON DUPLICATE KEY UPDATE ciphertext = VALUES(ciphertext), key_version = VALUES(key_version), rotated_at = CURRENT_TIMESTAMP(6)`,
    [randomUUID(), rows[0].id, ciphertext],
  );
  await database.query("UPDATE mailboxes SET status = 'PENDING' WHERE id = ?", [rows[0].id]);
  console.log(`Encrypted credentials stored for ${address}; mailbox remains PENDING.`);
} finally {
  await database.close();
}
