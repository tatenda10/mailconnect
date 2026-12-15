-- Upick Mail Connect initial schema.
-- Direct MySQL DDL; no ORM or generated schema is used.

CREATE TABLE companies (
  id CHAR(36) PRIMARY KEY,
  name VARCHAR(200) NOT NULL,
  status ENUM('ACTIVE','SUSPENDED') NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE users (
  id CHAR(36) PRIMARY KEY,
  email VARCHAR(320) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NULL,
  status ENUM('INVITED','ACTIVE','SUSPENDED','DISABLED') NOT NULL DEFAULT 'INVITED',
  email_verified_at TIMESTAMP(6) NULL,
  two_factor_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE roles (
  id CHAR(36) PRIMARY KEY,
  role_key VARCHAR(80) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE permissions (
  id CHAR(36) PRIMARY KEY,
  permission_key VARCHAR(120) NOT NULL UNIQUE,
  name VARCHAR(160) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE role_permissions (
  role_id CHAR(36) NOT NULL,
  permission_id CHAR(36) NOT NULL,
  PRIMARY KEY (role_id, permission_id),
  CONSTRAINT fk_role_permissions_role FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
  CONSTRAINT fk_role_permissions_permission FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE company_memberships (
  id CHAR(36) PRIMARY KEY,
  company_id CHAR(36) NOT NULL,
  user_id CHAR(36) NOT NULL,
  role_id CHAR(36) NOT NULL,
  status ENUM('ACTIVE','SUSPENDED','REVOKED') NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_company_user (company_id, user_id),
  KEY ix_membership_user (user_id, status),
  CONSTRAINT fk_membership_company FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT fk_membership_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_membership_role FOREIGN KEY (role_id) REFERENCES roles(id)
) ENGINE=InnoDB;

CREATE TABLE mailboxes (
  id CHAR(36) PRIMARY KEY,
  company_id CHAR(36) NOT NULL,
  owner_user_id CHAR(36) NULL,
  label VARCHAR(160) NOT NULL,
  address VARCHAR(320) NOT NULL,
  provider_key VARCHAR(80) NOT NULL,
  imap_host VARCHAR(255) NOT NULL,
  imap_port SMALLINT UNSIGNED NOT NULL,
  smtp_host VARCHAR(255) NOT NULL,
  smtp_port SMALLINT UNSIGNED NOT NULL,
  security_mode VARCHAR(30) NOT NULL,
  status ENUM('PENDING','ACTIVE','ERROR','DISABLED') NOT NULL DEFAULT 'PENDING',
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_company_mailbox (company_id, address),
  KEY ix_mailbox_company_status (company_id, status),
  CONSTRAINT fk_mailbox_company FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT fk_mailbox_owner FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE mailbox_credentials (
  id CHAR(36) PRIMARY KEY,
  mailbox_id CHAR(36) NOT NULL UNIQUE,
  ciphertext LONGBLOB NOT NULL,
  key_version VARCHAR(40) NOT NULL,
  rotated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CONSTRAINT fk_credential_mailbox FOREIGN KEY (mailbox_id) REFERENCES mailboxes(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE mailbox_permissions (
  id CHAR(36) PRIMARY KEY,
  mailbox_id CHAR(36) NOT NULL,
  user_id CHAR(36) NOT NULL,
  permission_key VARCHAR(80) NOT NULL,
  granted_by CHAR(36) NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  revoked_at TIMESTAMP(6) NULL,
  UNIQUE KEY uq_mailbox_user_permission (mailbox_id, user_id, permission_key),
  KEY ix_mailbox_permission_user (user_id, revoked_at),
  CONSTRAINT fk_mailbox_permission_mailbox FOREIGN KEY (mailbox_id) REFERENCES mailboxes(id) ON DELETE CASCADE,
  CONSTRAINT fk_mailbox_permission_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE email_drafts (
  id CHAR(36) PRIMARY KEY,
  company_id CHAR(36) NOT NULL,
  owner_user_id CHAR(36) NOT NULL,
  mailbox_id CHAR(36) NOT NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  status ENUM('DRAFT','AWAITING_APPROVAL','APPROVED','SENDING','SMTP_ACCEPTED','SMTP_FAILED','PARTIALLY_ACCEPTED','DELIVERY_UNCERTAIN','SENT_COPY_SAVED','SENT_COPY_FAILED','CANCELLED','EXPIRED') NOT NULL DEFAULT 'DRAFT',
  to_json JSON NOT NULL,
  cc_json JSON NOT NULL,
  bcc_json JSON NOT NULL,
  subject VARCHAR(400) NOT NULL,
  body_ciphertext LONGBLOB NOT NULL,
  body_digest CHAR(64) NOT NULL,
  expires_at TIMESTAMP(6) NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  KEY ix_draft_owner_status (company_id, owner_user_id, status),
  CONSTRAINT fk_draft_company FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT fk_draft_owner FOREIGN KEY (owner_user_id) REFERENCES users(id),
  CONSTRAINT fk_draft_mailbox FOREIGN KEY (mailbox_id) REFERENCES mailboxes(id)
) ENGINE=InnoDB;

CREATE TABLE attachments (
  id CHAR(36) PRIMARY KEY,
  company_id CHAR(36) NOT NULL,
  draft_id CHAR(36) NOT NULL,
  object_key VARCHAR(500) NOT NULL UNIQUE,
  original_name VARCHAR(255) NOT NULL,
  content_type VARCHAR(255) NULL,
  size_bytes BIGINT UNSIGNED NOT NULL,
  sha256 CHAR(64) NOT NULL,
  expires_at TIMESTAMP(6) NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  KEY ix_attachment_draft (company_id, draft_id),
  CONSTRAINT fk_attachment_draft FOREIGN KEY (draft_id) REFERENCES email_drafts(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE email_approvals (
  id CHAR(36) PRIMARY KEY,
  draft_id CHAR(36) NOT NULL,
  approver_user_id CHAR(36) NOT NULL,
  draft_version INT UNSIGNED NOT NULL,
  content_digest CHAR(64) NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  status ENUM('PENDING','USED','EXPIRED','REVOKED') NOT NULL DEFAULT 'PENDING',
  expires_at TIMESTAMP(6) NOT NULL,
  used_at TIMESTAMP(6) NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  KEY ix_approval_draft (draft_id, status, expires_at),
  CONSTRAINT fk_approval_draft FOREIGN KEY (draft_id) REFERENCES email_drafts(id) ON DELETE CASCADE,
  CONSTRAINT fk_approval_user FOREIGN KEY (approver_user_id) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE email_send_attempts (
  id CHAR(36) PRIMARY KEY,
  draft_id CHAR(36) NOT NULL,
  idempotency_key CHAR(64) NOT NULL UNIQUE,
  status VARCHAR(40) NOT NULL,
  smtp_result_json JSON NULL,
  accepted_recipients_json JSON NULL,
  refused_recipients_json JSON NULL,
  started_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  finished_at TIMESTAMP(6) NULL,
  KEY ix_send_attempt_draft (draft_id, status),
  CONSTRAINT fk_send_attempt_draft FOREIGN KEY (draft_id) REFERENCES email_drafts(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE audit_logs (
  id CHAR(36) PRIMARY KEY,
  company_id CHAR(36) NOT NULL,
  user_id CHAR(36) NULL,
  action VARCHAR(120) NOT NULL,
  target_type VARCHAR(80) NOT NULL,
  target_id CHAR(36) NULL,
  metadata_json JSON NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  KEY ix_audit_company_time (company_id, created_at),
  KEY ix_audit_user_time (user_id, created_at),
  CONSTRAINT fk_audit_company FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT fk_audit_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;
