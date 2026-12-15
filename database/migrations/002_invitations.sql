-- Direct-SQL invitation records. Tokens are stored only as SHA-256 hashes.
CREATE TABLE IF NOT EXISTS invitations (
  id CHAR(36) PRIMARY KEY,
  company_id CHAR(36) NOT NULL,
  email VARCHAR(320) NOT NULL,
  role_id CHAR(36) NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMP(6) NOT NULL,
  accepted_at TIMESTAMP(6) NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  KEY ix_invitation_email (company_id, email, accepted_at),
  CONSTRAINT fk_invitation_company FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT fk_invitation_role FOREIGN KEY (role_id) REFERENCES roles(id)
) ENGINE=InnoDB;
