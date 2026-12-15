# Upick Mail Connect — Tasks

## Completed

- [x] Inspect the existing Windows FastMCP server and mock tests.
- [x] Confirm the working local installation and its loopback process.
- [x] Add development-only fake IMAP and verified identity seam.
- [x] Test cross-user, cross-company, and revoked mailbox denials.
- [x] Produce Phase 1 audit and target architecture.
- [x] Produce initial database design.
- [x] Create an authenticated development MCP boundary with fake data.
- [x] Verify protected-resource metadata, bearer rejection, tool discovery,
      authorized mailbox access, and cross-mailbox denial.

## In progress

- [ ] Choose and pin the production Python/Node/MySQL versions.
- [ ] Create the monorepo application structure without disturbing the local
      compatibility files.
- [x] Implement the first direct-SQL persistent schema migration and database
      query helper.
- [x] Apply the initial migration to the empty local `emails_codex` database.
- [x] Wire API readiness checks to direct MySQL connectivity.

## Pending

- [ ] OAuth 2.1 authorization server/resource validation and discovery.
- [ ] Company, membership, role, permission, and mailbox-grant APIs.
- [ ] Provider-neutral IMAP/SMTP adapter with fake-provider tests.
- [ ] Persistent drafts, approvals, attachments, send attempts, and audit logs.
- [ ] Authenticated MCP `/mcp` endpoint.
- [ ] React admin and employee portals.
- [ ] Docker Compose, Nginx, health checks, backup and rollback runbooks.
- [ ] Security review and pilot with two users.

## Blocked / requires user action

- [ ] VPS access, DNS, and TLS changes require explicit authorization.
- [ ] Production OAuth client details and provider credentials are not yet
      available and must not be copied from the Windows installation.
- [ ] Live mailbox integration testing requires a separately approved test
      mailbox and explicit send authorization.
