"""Protocol and auth tests for the development hosted MCP boundary."""

from __future__ import annotations

import asyncio
import os
import subprocess
import sys
import time

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client


URL = "http://127.0.0.1:8787/mcp"
TOKEN = "dev-upick-token-change-me"


async def main() -> None:
    env = os.environ.copy()
    env["UPICK_DEV_BEARER_TOKEN"] = TOKEN
    process = subprocess.Popen(
        [sys.executable, "hosted_mcp.py"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )
    try:
        metadata = None
        async with httpx.AsyncClient() as client:
            for _ in range(40):
                try:
                    metadata = await client.get("http://127.0.0.1:8787/.well-known/oauth-protected-resource")
                    if metadata.status_code == 200:
                        break
                except httpx.HTTPError:
                    pass
                await asyncio.sleep(0.1)
            if metadata is None:
                stderr = "".join(process.stderr.readlines()) if process.stderr else ""
                raise AssertionError(f"Hosted MCP did not start. Server error: {stderr}")
            assert metadata.status_code == 200, metadata.text
            assert metadata.json()["scopes_supported"] == ["mail:read"]

            unauthorized = await client.get(URL)
            assert unauthorized.status_code in (401, 405), unauthorized.text

            authenticated_client = httpx.AsyncClient(headers={"Authorization": f"Bearer {TOKEN}"})
            async with authenticated_client as http:
                async with streamable_http_client(URL, http_client=http) as pipes:
                    async with ClientSession(*pipes[:2]) as session:
                        await session.initialize()
                        tools = {tool.name for tool in (await session.list_tools()).tools}
                        assert {"list_mailboxes", "list_folders", "search_email", "read_email"} <= tools
                        listed = await session.call_tool("list_mailboxes", {})
                        assert listed.structuredContent == {"result": ["alice@company-a.example"]}
                        folders = await session.call_tool("list_folders", {"mailbox": "alice@company-a.example"})
                        assert not folders.isError
                        denied = await session.call_tool("list_folders", {"mailbox": "bob@company-a.example"})
                        assert denied.isError
    finally:
        process.terminate()
        process.wait(timeout=10)


if __name__ == "__main__":
    asyncio.run(main())
