# Upick Mail Connect — Target Architecture

## Principles

- The authenticated server derives `company_id` and `user_id` from a verified
  token/session. They are never accepted as authority from an AI tool argument.
- Every mailbox, draft, attachment, approval, and audit query is tenant-scoped.
- IMAP remains the source of truth for mailbox contents; MySQL stores control
  plane data, drafts, send state, grants, and audit metadata.
- Sending is an explicit state machine with durable idempotency and no automatic
  retry after an uncertain SMTP result.
- The Windows connector remains a compatibility adapter, not the hosted trust
  boundary.

## Services

```text
Browser ──HTTPS──> Nginx ──> React employee/admin portal
                         └──> Node API ──> MySQL
                                      ├──> Redis (rate limits/jobs/state)
                                      └──> Python mail/MCP service
Browser/ChatGPT/Codex ─OAuth──> Nginx ──> authenticated /mcp
                                              └──> Python MCP service
Python mail service ─TLS──> provider IMAP/SMTP
```

The Node API owns users, companies, roles, invitations, sessions, OAuth
clients/tokens, mailbox grants, approvals, audit records, and management APIs.
The Python service owns provider adapters and MCP tool execution. A signed
internal service identity and tenant-scoped request context connect the two;
the Python service must fail closed when that context is missing or invalid.

## Request flow

1. OAuth/OIDC or portal authentication establishes the user and company.
2. The API validates issuer, audience, expiry, scopes, PKCE result, and token
   revocation state.
3. A request context is created from server-side membership and mailbox grants.
4. MCP tools receive only permitted mailbox references; arbitrary mailbox
   addresses are rejected unless authorized by the request context.
5. IMAP/SMTP adapters use credentials selected by the server for that mailbox.
6. Results are returned with safe metadata; audit records never contain full
   email bodies or secrets.

## Send state machine

`DRAFT` → `AWAITING_APPROVAL` → `APPROVED` → `SENDING` → `SMTP_ACCEPTED`

Terminal or separate outcome states:

- `CANCELLED`
- `EXPIRED`
- `SMTP_FAILED`
- `PARTIALLY_ACCEPTED`
- `DELIVERY_UNCERTAIN`
- `SENT_COPY_SAVED`
- `SENT_COPY_FAILED`

Approval is single-use, short-lived, bound to the user, draft version, exact
recipient/header/body digest, and attachment digests. The database enforces a
unique send-attempt idempotency key.

## Deployment boundary

The current `manager.py http` mode remains loopback/private for local use. It
must not be exposed as the public production `/mcp` endpoint. Production
deployment requires the authenticated remote MCP implementation, Nginx/TLS,
secrets outside the database, health checks, backups, and revocation tests.
