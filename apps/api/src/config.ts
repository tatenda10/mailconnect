import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  MCP_RESOURCE_URL: z.string().url().default("http://127.0.0.1:8787"),
  OAUTH_ISSUER_URL: z.string().url().default("https://auth.example.invalid"),
  OAUTH_AUDIENCE: z.string().min(1).default("http://127.0.0.1:8787"),
  OAUTH_JWKS_URL: z.string().url().optional(),
  DATABASE_URL: z.string().min(1).optional(),
  MAILBOX_ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/).optional(),
  DEV_BEARER_TOKEN: z.string().min(20).default("dev-api-token-change-me-123456"),
});

export type Config = z.infer<typeof schema>;

export function getConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const config = schema.parse(env);
  if (config.NODE_ENV === "production" && !config.OAUTH_JWKS_URL) {
    throw new Error("OAUTH_JWKS_URL is required in production");
  }
  if (config.NODE_ENV === "production" && !config.DATABASE_URL) {
    throw new Error("DATABASE_URL is required in production");
  }
  if (config.NODE_ENV === "production" && !config.MAILBOX_ENCRYPTION_KEY) {
    throw new Error("MAILBOX_ENCRYPTION_KEY is required in production");
  }
  return config;
}
