# Deployment Guide — Planned, Not Yet Executed

Production deployment is intentionally not configured or executed. No DNS,
VPS, mailbox, or TLS changes are authorized by this document.

## Target

- Ubuntu VPS
- `https://mailconnect.upick.co.zw`
- MCP endpoint: `https://mailconnect.upick.co.zw/mcp`
- Nginx at the public edge
- Docker Compose for web, API, MCP, MySQL, and Redis as required

## Required before deployment

1. Provision a dedicated VPS and non-root deployment account.
2. Supply production secrets through a secret manager or protected environment,
   never in the repository.
3. Configure DNS and obtain TLS certificates with explicit approval.
4. Run migrations and seed only non-sensitive development data first.
5. Confirm OAuth discovery, audience validation, revocation, tenant isolation,
   health checks, backups, and restore procedures.
6. Pilot with two users and a non-critical mailbox before enabling sends.

## Planned operational commands

The final implementation will provide versioned commands equivalent to:

```bash
docker compose config
docker compose run --rm api migrate
docker compose up -d
docker compose ps
docker compose logs --tail=200 api mcp nginx
```

These commands are placeholders for the future deployment package, not a claim
that production deployment is currently ready. Rollback will use an immutable
image tag, reversible migrations where possible, and a documented database
backup/restore procedure.
