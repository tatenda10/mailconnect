# Upick Mail Connect — Database Design

MySQL is the system of record for identity, tenant control, workflow state,
and audit metadata. Email bodies and full mailbox contents are not mirrored by
default. The application uses direct parameterized MySQL queries through
`mysql2/promise`; there is no ORM or generated schema layer.

## Core tables

- `companies(id, name, status, created_at, updated_at)`
- `users(id, email, password_hash, email_verified_at, two_factor_enabled,
  status, created_at, updated_at)`
- `roles(id, key, name)`
- `permissions(id, key, name)`
- `role_permissions(role_id, permission_id)`
- `company_memberships(id, company_id, user_id, role_id, status, created_at)`
- `invitations(id, company_id, email, role_id, token_hash, expires_at,
  accepted_at, created_at)`

## Mailbox and access tables

- `mailboxes(id, company_id, owner_user_id, label, address, provider_key,
  imap_host, imap_port, smtp_host, smtp_port, security_mode, status, ... )`
- `mailbox_credentials(id, mailbox_id, ciphertext, key_version, rotated_at,
  created_at)`
- `mailbox_permissions(id, mailbox_id, user_id, permission_key, granted_by,
  created_at, revoked_at)`
- `email_signatures(id, user_id, mailbox_id, name, body, is_default, ... )`

Credentials are encrypted application data using a key held outside MySQL.
Plaintext passwords and tokens must never enter logs, audit rows, or API
responses.

## Drafts, approvals, and delivery

- `email_drafts(id, company_id, owner_user_id, mailbox_id, version, status,
  to_json, cc_json, bcc_json, subject, body_ciphertext, body_digest,
  message_id, expires_at, created_at, updated_at)`
- `attachments(id, company_id, draft_id, object_key, original_name, size_bytes,
  content_type, sha256, status, created_at, expires_at)`
- `email_approvals(id, draft_id, draft_version, approver_user_id, token_hash,
  content_digest, status, expires_at, used_at, created_at)`
- `email_send_attempts(id, draft_id, idempotency_key, status, smtp_result_json,
  accepted_recipients_json, refused_recipients_json, started_at, finished_at)`
- `email_logs(id, company_id, mailbox_id, user_id, draft_id, event_type,
  provider_message_id, status, error_code, created_at)`

Unique constraints should include `(draft_id, version)` and
`(draft_id, idempotency_key)`. Approval use must be an atomic update that only
succeeds for an unused, unexpired row with the matching digest.

## OAuth and sessions

- `oauth_clients(id, client_id, client_secret_hash, redirect_uris_json,
  scopes_json, status, created_at)`
- `oauth_authorization_codes(id, client_id, user_id, code_hash,
  code_challenge, redirect_uri, expires_at, used_at)`
- `oauth_tokens(id, client_id, user_id, token_hash, token_type, scopes_json,
  expires_at, revoked_at, created_at)`
- `sessions(id, user_id, token_hash, ip_hash, user_agent_hash, expires_at,
  revoked_at, created_at)`

Authorization codes and refresh tokens are stored hashed. Refresh-token
rotation revokes the previous token family on reuse.

## Operations and billing

- `audit_logs(id, company_id, user_id, action, target_type, target_id,
  metadata_json, created_at)`
- `notifications(id, user_id, type, payload_json, read_at, created_at)`
- `company_settings(company_id, key, value_json, updated_at)`
- `subscription_plans(id, key, limits_json, created_at)`
- `subscriptions(id, company_id, plan_id, status, provider_ref, ... )`

Every tenant-owned table includes `company_id` directly or through a foreign
key path that is enforced in service queries. Add composite indexes beginning
with `company_id` and relevant ownership/access columns.
