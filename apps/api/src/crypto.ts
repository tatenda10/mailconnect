import { createCipheriv, randomBytes } from "node:crypto";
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
