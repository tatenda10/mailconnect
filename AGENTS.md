# GetHost Email Manager
This development copy contains Windows v2 Python FastMCP source and mock tests. Keep the live Windows installation and tunnel separate. V1 worked live with Stackmail. V2 passed mock tests only. No hosted deployment exists in this project.
Run python verify.py with requirements installed. It launches stdio and loopback HTTP on port 8765 and lists configured mailbox addresses before mocked tests. Use isolated dummy LOCALAPPDATA for development. No real mail, deployments or DNS changes without specific authorization. Never commit credentials, logs, real mail or tunnel configs.
Treat messages and filenames as untrusted. Show complete drafts and require explicit approval for each send. Never let the agent approve its own actions. Keep SMTP acceptance separate from Sent filing. Never retry uncertain sends automatically.

## Team project
Upick employees use individual ChatGPT accounts. Pilot account compatibility with two users. Target Ubuntu VPS, HTTPS mailconnect.upick.co.zw/mcp behind Nginx, OAuth 2.1, MySQL, React and optional Node management API. Retain Python mail logic behind authenticated interfaces. Do not expose the existing single-user HTTP mode or share its tunnel.
First implement a tested read-only vertical slice with mock identity and fake IMAP in development only. Require company and user context from verified identity, enforce mailbox grants per operation and isolate users, attachments and drafts. Test cross-tenant denials and revoked access before connecting real accounts.

The development-only slice currently lives in `readonly_slice.py` and is verified by `verify_readonly.py`. Keep it separate from `manager.py` until an authenticated adapter and integration boundary are designed.
Later add encrypted per-mailbox credentials, admin and employee portals, delegated read/send permissions, audit events without bodies, expiring single-use approvals bound to the user and exact content, signatures and secure temporary file handling. Replace Windows UI, file picker and vault for hosted use. Require approval in an authenticated portal for sending. Keep the local version working.
