import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, describe, it } from "node:test";
import { createApp } from "./server.js";
import { getConfig } from "./config.js";

const config = getConfig({ NODE_ENV: "test", DEV_BEARER_TOKEN: "dev-api-token-change-me-123456" });
const app = createApp(config);
const server = createServer(app);
let baseUrl = "";

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not start");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

async function get(path: string, token?: string): Promise<Response> {
  return fetch(baseUrl + path, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
}

describe("Upick API security boundary", () => {
  it("serves health and protected-resource metadata", async () => {
    assert.equal((await get("/healthz")).status, 200);
    const metadata = await get("/.well-known/oauth-protected-resource");
    assert.equal(metadata.status, 200);
    assert.ok((await metadata.json()).scopes_supported.includes("mail:read"));
  });

  it("rejects requests without a bearer token", async () => {
    const response = await get("/api/v1/me");
    assert.equal(response.status, 401);
    assert.match(response.headers.get("www-authenticate") ?? "", /resource_metadata/);
  });

  it("resolves development identity only from the verified bearer", async () => {
    const response = await get("/api/v1/me", "dev-api-token-change-me-123456");
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).identity, {
      userId: "alice",
      companyId: "company-a",
      scopes: ["mail:read"],
      subject: "alice",
    });
  });
});
