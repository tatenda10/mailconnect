import dotenv from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import tls from "node:tls";
import { createDatabase } from "./db.js";
import { getConfig } from "./config.js";
import { decryptMailboxSecret } from "./crypto.js";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../");
dotenv.config({ path: resolve(projectRoot, ".env") });

const arg = (name: string) => process.argv.find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3);
const address = arg("address");
const recipient = arg("to");
if (!address || !recipient || !process.argv.includes("--confirm-send")) {
  throw new Error("usage: smtp-test --address=sender@example.com --to=approved@example.com --confirm-send");
}
const allowlist = (process.env.SMTP_TEST_RECIPIENTS ?? "").split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
if (!allowlist.includes(recipient.toLowerCase())) throw new Error("recipient_not_in_smtp_test_allowlist");

const config = getConfig();
if (!config.DATABASE_URL) throw new Error("database_not_configured");
const database = createDatabase(config.DATABASE_URL);

class SmtpSession {
  private buffer = "";
  constructor(private readonly socket: tls.TLSSocket) {}
  private async line(): Promise<string> {
    while (!this.buffer.includes("\n")) {
      const [chunk] = await once(this.socket, "data");
      this.buffer += Buffer.from(chunk).toString("utf8");
    }
    const index = this.buffer.indexOf("\n");
    const line = this.buffer.slice(0, index).replace(/\r$/, "");
    this.buffer = this.buffer.slice(index + 1);
    return line;
  }
  async response(): Promise<{ code: number; lines: string[] }> {
    const lines: string[] = [];
    while (true) {
      const line = await this.line();
      lines.push(line);
      if (/^\d{3} /.test(line)) return { code: Number(line.slice(0, 3)), lines };
    }
  }
  command(value: string) { this.socket.write(`${value}\r\n`); }
  async expect(...codes: number[]) { const result = await this.response(); if (!codes.includes(result.code)) throw new Error(`smtp_${result.code}`); }
}

const rows = await database.query<any[]>(
  `SELECT m.id, m.address, m.smtp_host, m.smtp_port, c.ciphertext
     FROM mailboxes m JOIN mailbox_credentials c ON c.mailbox_id = m.id
    WHERE m.address = ? AND m.status = 'ACTIVE' LIMIT 1`,
  [address],
);
if (!rows.length) throw new Error("active_mailbox_or_credentials_not_found");
const secret = decryptMailboxSecret<{ username: string; password: string }>(config, Buffer.from(rows[0].ciphertext));
const socket = tls.connect({ host: rows[0].smtp_host, port: rows[0].smtp_port, servername: rows[0].smtp_host, rejectUnauthorized: true });
socket.setTimeout(20_000);
const smtp = new SmtpSession(socket);
try {
  await once(socket, "secureConnect");
  await smtp.expect(220);
  smtp.command(`EHLO mailconnect.upick.co.zw`); await smtp.expect(250);
  smtp.command("AUTH LOGIN"); await smtp.expect(334);
  smtp.command(Buffer.from(secret.username).toString("base64")); await smtp.expect(334);
  smtp.command(Buffer.from(secret.password).toString("base64")); await smtp.expect(235);
  smtp.command(`MAIL FROM:<${address}>`); await smtp.expect(250);
  smtp.command(`RCPT TO:<${recipient}>`); await smtp.expect(250, 251);
  smtp.command("DATA"); await smtp.expect(354);
  const message = `From: ${address}\r\nTo: ${recipient}\r\nSubject: Upick Mail Connect SMTP test\r\nDate: ${new Date().toUTCString()}\r\n\r\nThis is a controlled SMTP connectivity test from Upick Mail Connect.\r\n`;
  socket.write(`${message.replace(/^\./gm, "..")}\r\n.\r\n`);
  await smtp.expect(250);
  smtp.command("QUIT");
  await smtp.expect(221);
  console.log(`SMTP accepted test message for ${recipient}. No retry was attempted.`);
} catch (error) {
  console.error(`SMTP test failed or outcome is uncertain: ${error instanceof Error ? error.message : "unknown_error"}`);
  process.exitCode = 1;
} finally {
  socket.destroy();
  await database.close();
}
