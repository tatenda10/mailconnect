import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Config } from "./config.js";

const VERSION = "v1";

function keyFromConfig(config: Config): Buffer {
  if (!config.MAILBOX_ENCRYPTION_KEY) throw new Error("mailbox_encryption_key_missing");
  return Buffer.from(config.MAILBOX_ENCRYPTION_KEY, "hex");
}

export function encryptMailboxSecret(config: Config, value: unknown): Buffer {
  const key = keyFromConfig(config);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from(`${VERSION}:`), iv, tag, ciphertext]);
}

export function decryptMailboxSecret<T>(config: Config, packed: Buffer): T {
  const prefix = Buffer.from(`${VERSION}:`);
  if (!packed.subarray(0, prefix.length).equals(prefix)) throw new Error("unsupported_ciphertext_version");
  const ivStart = prefix.length;
  const iv = packed.subarray(ivStart, ivStart + 12);
  const tag = packed.subarray(ivStart + 12, ivStart + 28);
  const ciphertext = packed.subarray(ivStart + 28);
  if (iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) throw new Error("invalid_ciphertext");
  if (!config.MAILBOX_ENCRYPTION_KEY) throw new Error("mailbox_encryption_key_missing");
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(config.MAILBOX_ENCRYPTION_KEY, "hex"), iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  return JSON.parse(plaintext) as T;
}
