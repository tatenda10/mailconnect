import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import type { Request, RequestHandler } from "express";
import type { Config } from "./config.js";

export type Identity = {
  userId: string;
  companyId: string;
  scopes: string[];
  subject: string;
};

declare global {
  namespace Express {
    interface Request {
      identity?: Identity;
    }
  }
}

function claimString(payload: JWTPayload, key: string): string | undefined {
  const value = payload[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function firstClaimString(payload: JWTPayload, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = claimString(payload, key);
    if (value) return value;
  }
  return undefined;
}

function scopes(payload: JWTPayload): string[] {
  const value = payload.scope;
  if (typeof value === "string") return value.split(" ").filter(Boolean);
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  return [];
}

async function verifyBearer(request: Request, config: Config): Promise<Identity> {
  const header = request.header("authorization");
  const token = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) throw new Error("missing_token");

  if (config.NODE_ENV !== "production" && token === config.DEV_BEARER_TOKEN) {
    return { userId: "alice", companyId: "company-a", scopes: ["mail:read"], subject: "alice" };
  }
  if (!config.OAUTH_JWKS_URL) throw new Error("token_verifier_not_configured");

  const keyset = createRemoteJWKSet(new URL(config.OAUTH_JWKS_URL));
  const { payload } = await jwtVerify(token, keyset, {
    issuer: config.OAUTH_ISSUER_URL,
    audience: config.OAUTH_AUDIENCE,
  });
  const subject = claimString(payload, "sub");
  const email = firstClaimString(payload, ["https://upick.co.zw/email", "email"]);
  const userId = firstClaimString(payload, ["https://upick.co.zw/user_id", "user_id"]) ?? email ?? subject;
  const companyId = firstClaimString(payload, ["https://upick.co.zw/company_id", "company_id"]);
  if (!subject || !userId || !companyId) throw new Error("tenant_claims_missing");
  return { userId, companyId, scopes: scopes(payload), subject };
}

export function requireIdentity(config: Config): RequestHandler {
  return async (request, response, next) => {
    try {
      request.identity = await verifyBearer(request, config);
      next();
    } catch (error) {
      const code = error instanceof Error ? error.message : "invalid_token";
      response
        .status(401)
        .set("WWW-Authenticate", `Bearer resource_metadata=\"${config.MCP_RESOURCE_URL}/.well-known/oauth-protected-resource\"`)
        .json({ error: "unauthorized", code });
    }
  };
}
