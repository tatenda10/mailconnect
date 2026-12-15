-- Required by the admin invitation flow. Safe to run repeatedly.
INSERT IGNORE INTO roles (id, role_key, name)
VALUES (UUID(), 'employee', 'Employee');
