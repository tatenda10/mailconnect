# Development Guide

## Current local compatibility service

The existing Windows service is the working compatibility baseline. It uses
the project virtual environment, Windows Credential Manager, Stackmail IMAP
and SMTP, and a loopback Streamable HTTP process. Do not expose it publicly.

```powershell
python -m pip install -r requirements.txt
$env:LOCALAPPDATA = "$PWD\.dev-localappdata"
python verify.py
```

The command above requires the dependencies and launches local stdio/loopback
checks. It must use an isolated `LOCALAPPDATA` during development. It must not
be pointed at real credentials for tests.

## Hosted API foundation

The Node/TypeScript API uses direct parameterized MySQL queries via
`mysql2/promise`. The schema is maintained as SQL under `database/migrations/`;
no ORM layer is used.

```powershell
npm install
npm run build
npm test
```

The local `.env` file is gitignored and contains the development database URL.
Replace its values before any production work; never commit it.

## Read-only security slice

This slice has no external dependencies and never connects to real mail:

```powershell
python verify_readonly.py
```

It is the reference behavior for verified identity, tenant isolation, mailbox
grants, and immediate revocation. Hosted adapters must preserve these tests.

## Authenticated development MCP boundary

This local server proves the hosted resource-server boundary using fake data and
a fixed development bearer token. It is not a production OAuth issuer.

```powershell
.venv\Scripts\python.exe verify_hosted_mcp.py
```

The test verifies protected-resource metadata, unauthenticated rejection,
authenticated Streamable HTTP tool discovery, mailbox access, and a denied
cross-mailbox request.

## Runtime notes

The currently running local installation uses its `.venv` Python runtime. Use
one declared project runtime for future development and CI; do not assume the
system Python version matches it. Never commit `.env`, mailbox credentials,
logs, tunnel configuration, or real mail.
