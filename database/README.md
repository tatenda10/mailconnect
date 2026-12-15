# Database

The hosted API uses direct parameterized MySQL queries through
`mysql2/promise`. There is no ORM.

The initial schema is in `migrations/001_initial.sql`. Apply migrations with a
reviewed migration runner in the deployment environment; never paste
production credentials into shell history or commit them to this repository.

All tenant-owned queries must include the authenticated `company_id` and the
appropriate user/mailbox grant predicates. Use transactions for approval
consumption, send-attempt idempotency, and audit-event writes.
