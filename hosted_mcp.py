"""Authenticated development MCP boundary for the hosted architecture.

This server uses a fixed development bearer token and fake IMAP data only. It
is intentionally not a production OAuth server. Production must replace the
verifier with an external OAuth 2.1 authorization server and keep the same
resource-server boundary and tenant checks.
"""

from __future__ import annotations

import os
from typing import Any

from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.auth.provider import AccessToken, TokenVerifier
from mcp.server.auth.settings import AuthSettings
from mcp.server.fastmcp import Context, FastMCP

from readonly_slice import FakeIMAP, FakeMessage, MailboxGrant, ReadOnlyMailService, VerifiedIdentity


DEV_TOKEN = os.environ.get("UPICK_DEV_BEARER_TOKEN", "dev-upick-token-change-me")
RESOURCE_URL = os.environ.get("UPICK_MCP_RESOURCE_URL", "http://127.0.0.1:8787")
ISSUER_URL = os.environ.get("UPICK_OAUTH_ISSUER_URL", "https://auth.example.invalid")


class DevelopmentTokenVerifier(TokenVerifier):
    """A deterministic verifier for local tests; never use in production."""

    async def verify_token(self, token: str) -> AccessToken | None:
        if token != DEV_TOKEN:
            return None
        return AccessToken(
            token=token,
            client_id="local-test-client",
            scopes=["mail:read"],
            resource=RESOURCE_URL,
            subject="alice",
            claims={"company_id": "company-a", "user_id": "alice"},
        )


def fake_service() -> ReadOnlyMailService:
    alice_box = "alice@company-a.example"
    bob_box = "bob@company-a.example"
    store = FakeIMAP(
        {
            alice_box: {"INBOX": [FakeMessage("a-1", "customer@example.net", alice_box, "Welcome", "Hello Alice", True)]},
            bob_box: {"INBOX": [FakeMessage("b-1", "customer@example.net", bob_box, "Private", "Hello Bob")]},
        }
    )
    return ReadOnlyMailService(
        store,
        [MailboxGrant("company-a", "alice", alice_box)],
    )


service = fake_service()
mcp = FastMCP(
    "Upick Mail Connect (development)",
    instructions="Development-only authenticated read-only MCP boundary.",
    host="127.0.0.1",
    port=int(os.environ.get("UPICK_MCP_PORT", "8787")),
    streamable_http_path="/mcp",
    stateless_http=True,
    json_response=True,
    token_verifier=DevelopmentTokenVerifier(),
    auth=AuthSettings(
        issuer_url=ISSUER_URL,
        resource_server_url=RESOURCE_URL,
        required_scopes=["mail:read"],
    ),
)


def identity_from_token() -> VerifiedIdentity:
    access = get_access_token()
    if access is None or not access.claims:
        raise PermissionError("Authenticated identity required")
    claims: dict[str, Any] = access.claims
    company_id = claims.get("company_id")
    user_id = claims.get("user_id")
    if not isinstance(company_id, str) or not isinstance(user_id, str):
        raise PermissionError("Authenticated tenant context missing")
    return VerifiedIdentity(company_id=company_id, user_id=user_id)


@mcp.tool()
def list_mailboxes(ctx: Context) -> list[str]:
    """List only mailboxes granted to the authenticated user."""
    return service.list_mailboxes(identity_from_token())


@mcp.tool()
def list_folders(mailbox: str, ctx: Context) -> list[dict]:
    """List folders for an authorized mailbox."""
    return service.list_folders(identity_from_token(), mailbox)


@mcp.tool()
def search_email(mailbox: str, folder: str = "INBOX", query: str = "", ctx: Context = None) -> list[dict]:
    """Search fake development mail for the authenticated user."""
    return service.search_email(identity_from_token(), mailbox, folder, query)


@mcp.tool()
def read_email(mailbox: str, ref: str, folder: str = "INBOX", ctx: Context = None) -> dict:
    """Read one authorized development message."""
    return service.read_email(identity_from_token(), mailbox, ref, folder)


if __name__ == "__main__":
    mcp.run(transport="streamable-http")
