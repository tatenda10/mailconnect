"""Standard-library tests for the development-only read-only mail slice."""

import unittest

from readonly_slice import (
    AccessDenied,
    FakeIMAP,
    FakeMessage,
    MailboxGrant,
    ReadOnlyMailService,
    VerifiedIdentity,
)


class ReadOnlySliceTests(unittest.TestCase):
    def setUp(self):
        self.alice = VerifiedIdentity("company-a", "alice")
        self.bob = VerifiedIdentity("company-a", "bob")
        self.other_company = VerifiedIdentity("company-b", "alice")
        self.alice_box = "alice@company-a.example"
        self.bob_box = "bob@company-a.example"
        self.store = FakeIMAP(
            {
                self.alice_box: {
                    "INBOX": [
                        FakeMessage(
                            "a-1",
                            "customer@example.net",
                            self.alice_box,
                            "Welcome",
                            "Hello Alice",
                            unread=True,
                        )
                    ],
                    "Archive": [],
                },
                self.bob_box: {
                    "INBOX": [
                        FakeMessage(
                            "b-1",
                            "customer@example.net",
                            self.bob_box,
                            "Private",
                            "Hello Bob",
                        )
                    ]
                },
            }
        )
        self.alice_grant = MailboxGrant("company-a", "alice", self.alice_box)
        self.bob_grant = MailboxGrant("company-a", "bob", self.bob_box)
        self.service = ReadOnlyMailService(self.store, [self.alice_grant, self.bob_grant])

    def test_read_only_vertical_slice(self):
        self.assertEqual(self.service.list_mailboxes(self.alice), [self.alice_box])
        self.assertEqual(
            self.service.list_folders(self.alice, self.alice_box),
            [{"folder": "Archive", "total": 0, "unread": 0},
             {"folder": "INBOX", "total": 1, "unread": 1}],
        )
        result = self.service.search_email(self.alice, self.alice_box, query="welcome")
        self.assertEqual(result[0]["ref"], "a-1")
        self.assertEqual(self.service.read_email(self.alice, self.alice_box, "a-1")["body"], "Hello Alice")

    def test_cross_user_and_cross_tenant_access_is_denied(self):
        with self.assertRaises(AccessDenied):
            self.service.list_folders(self.bob, self.alice_box)
        with self.assertRaises(AccessDenied):
            self.service.read_email(self.other_company, self.alice_box, "a-1")
        self.assertEqual(self.service.list_mailboxes(self.bob), [self.bob_box])

    def test_revoked_access_is_denied_immediately(self):
        self.service.revoke(self.alice_grant)
        self.assertEqual(self.service.list_mailboxes(self.alice), [])
        with self.assertRaises(AccessDenied):
            self.service.search_email(self.alice, self.alice_box)


if __name__ == "__main__":
    unittest.main()
