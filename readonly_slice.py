"""Development-only tenant-isolated read-only mail slice.

This module deliberately uses an in-memory fake store. It is the seam for
verified identity and mailbox-grant enforcement before any real IMAP adapter
is introduced. It must not be used as a production mail backend.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable


class AccessDenied(PermissionError):
    """The verified identity is not allowed to access the requested mailbox."""


@dataclass(frozen=True)
class VerifiedIdentity:
    company_id: str
    user_id: str


@dataclass(frozen=True)
class MailboxGrant:
    company_id: str
    user_id: str
    mailbox: str


@dataclass(frozen=True)
class FakeMessage:
    ref: str
    sender: str
    recipient: str
    subject: str
    body: str
    unread: bool = False


class FakeIMAP:
    """Small fake IMAP store with stable, test-friendly message references."""

    def __init__(self, mailboxes: dict[str, dict[str, list[FakeMessage]]] | None = None):
        self.mailboxes = mailboxes or {}

    def folders(self, mailbox: str) -> list[str]:
        return sorted(self.mailboxes.get(mailbox, {}))

    def messages(self, mailbox: str, folder: str) -> list[FakeMessage]:
        if folder not in self.mailboxes.get(mailbox, {}):
            raise KeyError("Unknown folder")
        return list(self.mailboxes[mailbox][folder])


class ReadOnlyMailService:
    """Read-only operations guarded by verified identity and current grants."""

    def __init__(self, store: FakeIMAP, grants: Iterable[MailboxGrant]):
        self.store = store
        self._grants = set(grants)

    def grant(self, grant: MailboxGrant) -> None:
        self._grants.add(grant)

    def revoke(self, grant: MailboxGrant) -> None:
        self._grants.discard(grant)

    def _check(self, identity: VerifiedIdentity, mailbox: str) -> None:
        if not any(
            grant.company_id == identity.company_id
            and grant.user_id == identity.user_id
            and grant.mailbox == mailbox
            for grant in self._grants
        ):
            raise AccessDenied("Mailbox access denied")

    def list_mailboxes(self, identity: VerifiedIdentity) -> list[str]:
        return sorted(
            grant.mailbox
            for grant in self._grants
            if grant.company_id == identity.company_id
            and grant.user_id == identity.user_id
            and grant.mailbox in self.store.mailboxes
        )

    def list_folders(self, identity: VerifiedIdentity, mailbox: str) -> list[dict]:
        self._check(identity, mailbox)
        return [
            {
                "folder": folder,
                "total": len(messages := self.store.messages(mailbox, folder)),
                "unread": sum(message.unread for message in messages),
            }
            for folder in self.store.folders(mailbox)
        ]

    def search_email(
        self,
        identity: VerifiedIdentity,
        mailbox: str,
        folder: str = "INBOX",
        query: str = "",
    ) -> list[dict]:
        self._check(identity, mailbox)
        needle = query.casefold()
        rows = []
        for message in self.store.messages(mailbox, folder):
            haystack = " ".join(
                (message.sender, message.recipient, message.subject, message.body)
            ).casefold()
            if needle and needle not in haystack:
                continue
            rows.append(
                {
                    "mailbox": mailbox,
                    "folder": folder,
                    "ref": message.ref,
                    "sender": message.sender,
                    "to": message.recipient,
                    "subject": message.subject,
                    "unread": message.unread,
                }
            )
        return rows

    def read_email(
        self, identity: VerifiedIdentity, mailbox: str, ref: str, folder: str = "INBOX"
    ) -> dict:
        self._check(identity, mailbox)
        for message in self.store.messages(mailbox, folder):
            if message.ref == ref:
                return {
                    "mailbox": mailbox,
                    "folder": folder,
                    "ref": message.ref,
                    "sender": message.sender,
                    "to": message.recipient,
                    "subject": message.subject,
                    "body": message.body,
                    "unread": message.unread,
                }
        raise KeyError("Unknown message reference")
