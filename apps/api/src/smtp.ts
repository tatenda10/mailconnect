import { once } from "node:events";
import tls from "node:tls";
import type { Config } from "./config.js";
import type { Database } from "./db.js";
import { decryptMailboxSecret } from "./crypto.js";

type MailSecret = { username: string; password: string };
export class SmtpDeliveryError extends Error { constructor(message: string, readonly uncertain: boolean) { super(message); } }

class SmtpSession {
  private buffer = "";
  constructor(private readonly socket: tls.TLSSocket) {}
  private async line(): Promise<string> { while (!this.buffer.includes("\n")) { const [chunk] = await once(this.socket, "data"); this.buffer += Buffer.from(chunk).toString("utf8"); } const index = this.buffer.indexOf("\n"); const line = this.buffer.slice(0, index).replace(/\r$/, ""); this.buffer = this.buffer.slice(index + 1); return line; }
  async response(): Promise<{ code: number; lines: string[] }> { const lines: string[] = []; while (true) { const line = await this.line(); lines.push(line); if (/^\d{3} /.test(line)) return { code: Number(line.slice(0, 3)), lines }; } }
  command(value: string) { this.socket.write(`${value}\r\n`); }
  async expect(...codes: number[]) { const result = await this.response(); if (!codes.includes(result.code)) throw new SmtpDeliveryError(`smtp_${result.code}`, false); }
}

export async function sendMailboxEmail(database: Database, config: Config, mailboxId: string, from: string, to: string[], cc: string[], bcc: string[], subject: string, body: string) {
  const rows = await database.query<any[]>(`SELECT m.smtp_host, m.smtp_port, c.ciphertext FROM mailboxes m JOIN mailbox_credentials c ON c.mailbox_id = m.id WHERE m.id = ? AND m.status = 'ACTIVE' LIMIT 1`, [mailboxId]);
  if (!rows.length) throw new SmtpDeliveryError("active_mailbox_or_credentials_not_found", false);
  const secret = decryptMailboxSecret<MailSecret>(config, Buffer.from(rows[0].ciphertext));
  const socket = tls.connect({ host: rows[0].smtp_host, port: rows[0].smtp_port, servername: rows[0].smtp_host, rejectUnauthorized: true });
  socket.setTimeout(20_000);
  const smtp = new SmtpSession(socket);
  const recipients = [...to, ...cc, ...bcc];
  try {
    await once(socket, "secureConnect"); await smtp.expect(220);
    smtp.command("EHLO mailconnect.upick.co.zw"); await smtp.expect(250);
    smtp.command("AUTH LOGIN"); await smtp.expect(334);
    smtp.command(Buffer.from(secret.username).toString("base64")); await smtp.expect(334);
    smtp.command(Buffer.from(secret.password).toString("base64")); await smtp.expect(235);
    smtp.command(`MAIL FROM:<${from}>`); await smtp.expect(250);
    for (const recipient of recipients) { smtp.command(`RCPT TO:<${recipient}>`); await smtp.expect(250, 251); }
    smtp.command("DATA"); await smtp.expect(354);
    const headers = [`From: ${from}`, `To: ${to.join(", ")}`, ...(cc.length ? [`Cc: ${cc.join(", ")}`] : []), `Subject: ${subject}`, `Date: ${new Date().toUTCString()}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8"];
    socket.write(`${[...headers, "", body].join("\r\n").replace(/^\./gm, "..")}\r\n.\r\n`);
    await smtp.expect(250);
    smtp.command("QUIT"); await smtp.expect(221);
    return { acceptedRecipients: recipients };
  } catch (error) {
    if (error instanceof SmtpDeliveryError) throw error;
    throw new SmtpDeliveryError(error instanceof Error ? error.message : "smtp_outcome_uncertain", true);
  } finally { socket.destroy(); }
}
