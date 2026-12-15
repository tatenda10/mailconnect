# Upick Mail Connect — Phase 1 Audit

Date: 2026-12-12

Scope: `manager.py`, `verify.py`, `readonly_slice.py`, `verify_readonly.py`,
local configuration shape, and the running Windows installation. No real
mail was read or sent during this audit.

## Current baseline

The existing local installation is operational: Outlook is configured for
`tatenda@upick.co.zw`, and a running process uses `.venv\Scripts\python.exe
manager.py http` on `127.0.0.1:8765`. The project copy contains the FastMCP
server and mock tests. The new development-only read-only slice is isolated
in `readonly_slice.py` and does not connect to real mail.

## Findings

### Critical production blockers

1. **No authenticated remote identity.** `manager.py` trusts the `mailbox`
   argument supplied to every tool. The tokenised loopback HTTP path is not an
   OAuth resource server and cannot establish company, user, audience, or
   mailbox grants.
2. **Single-user credential model.** Mailbox credentials are resolved from a
   Windows keyring and a local JSON account map. This cannot support a hosted
   multi-company service or independent credential isolation.
3. **Unauthenticated hosted exposure risk.** The HTTP mode is intended for a
   private tunnel only. It must not be placed directly behind a public reverse
   proxy until OAuth discovery, token validation, audience checks, and grant
   enforcement exist.
4. **In-memory draft and send state.** `pending` is process-local, expires in
   15 minutes, is lost on restart, and is not safe across multiple workers.
5. **Windows-only workflow.** Credential Manager, Tkinter approval, and the
   Windows file picker prevent Ubuntu deployment.

### High-risk correctness and security issues

6. **Approval state is not persistent or web-bound.** Approval is tied to the
   local MCP context or desktop window, not a durable single-use approval bound
   to authenticated user, exact content, and attachment hashes.
7. **Draft is consumed before approval.** `request_send` removes the pending
   item before approval. Cancellation or an unavailable approval mechanism
   loses the in-memory draft rather than preserving an auditable state.
8. **No durable send state or audit trail.** SMTP acceptance, recipient-level
   refusal, uncertain outcome, Sent filing, and failures are returned as text
   but not stored in durable records.
9. **Sent filing is best effort only.** Folder discovery is heuristic and the
   duplicate check is limited to a Message-ID search. It needs provider-aware
   folder mapping, an idempotency key, and separate filing status.
10. **Attachment downloads are local-path based.** Files are written as inert
    `.download` files, but there is no hosted object storage, expiry, access
    binding, malware scanning boundary, or authenticated download URL.
11. **Email content remains untrusted.** The current code correctly avoids
    treating message content as approval, but the hosted design must preserve
    this rule through the API, UI, logs, and AI-facing tool descriptions.
12. **Input and IMAP coverage are incomplete.** Folder parsing, search criteria,
    HTML/body handling, provider-specific folder names, pagination, and
    concurrency need adapter-level tests against a fake IMAP implementation.

### Maintainability and scalability issues

13. `manager.py` combines transport, credential access, IMAP operations,
    composition, approval, and Windows UI in one module.
14. Global mutable state and synchronous IMAP/SMTP operations do not provide a
    safe multi-worker execution model.
15. The existing test command imports `mcp` before running mock tests and thus
    cannot run in a clean Python environment without installed dependencies.
16. The project has no migrations, deployment files, health checks, structured
    logs, backup plan, or CI configuration.
17. The current shell Python is 3.9 while the running local process uses the
    project virtual environment's Python 3.13. The supported runtime must be
    declared and tested explicitly.

## What is already safe to preserve

- TLS certificate validation for IMAP and SMTP connections.
- SMTP acceptance is already distinguished from Sent filing in the returned
  status, and uncertain SMTP outcomes are not automatically retried.
- Search-result references include mailbox, folder, and UIDVALIDITY-derived
  material, preventing stale references from silently targeting another folder.
- Draft previews include recipients, subject, body, and attachment metadata.
- The read-only development slice tests cross-user, cross-company, and revoked
  mailbox access without touching real mail.

## Required remediation order

1. Establish authenticated identity and tenant/mailbox authorization at one
   service boundary.
2. Move drafts, approvals, send attempts, audit events, and attachment metadata
   into durable storage with idempotency constraints.
3. Extract the email engine behind a provider-neutral adapter while retaining
   the current local adapter.
4. Implement OAuth-protected Streamable HTTP MCP only after the resource server
   and grant checks are tested.
5. Add the management API, portals, deployment stack, and operational controls.

No production deployment or DNS change is authorized by this audit.
