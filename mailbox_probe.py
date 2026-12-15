"""One-time read-only IMAP connectivity probe.

The password is requested from the operator's TTY and is never accepted as a
CLI argument, printed, logged, or written to disk. SMTP is deliberately not
contacted. This is an onboarding probe, not the production mailbox service.
"""

from __future__ import annotations

import argparse
import getpass
import imaplib
import ssl
import sys


def main() -> int:
    parser = argparse.ArgumentParser(description="Read-only IMAP probe")
    parser.add_argument("--address", required=True)
    parser.add_argument("--username", required=True)
    parser.add_argument("--host", required=True)
    parser.add_argument("--port", type=int, default=993)
    args = parser.parse_args()

    password = getpass.getpass(f"Password for {args.username} (hidden): ")
    context = ssl.create_default_context()
    client: imaplib.IMAP4_SSL | None = None
    try:
        client = imaplib.IMAP4_SSL(args.host, args.port, ssl_context=context)
        client.login(args.username, password)
        status, rows = client.list()
        if status != "OK":
            raise RuntimeError("IMAP folder listing failed")

        status, _ = client.select("INBOX", readonly=True)
        if status != "OK":
            raise RuntimeError("IMAP INBOX selection failed")

        status, data = client.search(None, "ALL")
        if status != "OK":
            raise RuntimeError("IMAP message search failed")

        message_ids = (data[0] or b"").split()
        print(f"Connected: {args.address}")
        print(f"Folders: {len(rows or [])}")
        print(f"INBOX messages: {len(message_ids)}")
        print("Mode: read-only IMAP; SMTP was not contacted")
        return 0
    except (OSError, imaplib.IMAP4.error, RuntimeError) as error:
        print(f"IMAP probe failed: {error.__class__.__name__}", file=sys.stderr)
        return 1
    finally:
        if client is not None:
            try:
                client.logout()
            except Exception:
                pass


if __name__ == "__main__":
    raise SystemExit(main())
