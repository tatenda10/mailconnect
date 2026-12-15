import { useAuth0 } from "@auth0/auth0-react";
import { useEffect, useState } from "react";

type Mailbox = { id: string; label: string; address: string; provider_key: string; status: string; grant_count: number };
type User = { id: string; email: string; role_key: string; status: string };
type Draft = { id: string; owner_email: string; mailbox: string; status: string; subject: string; to_json: string; expires_at: string };
type DraftDetail = { id: string; owner_email: string; mailbox: string; status: string; to: string[]; cc: string[]; bcc: string[]; subject: string; body: string; bodyDigest: string; expiresAt: string };
const api = "";
const emptyForm = { label: "", address: "", providerKey: "stackmail", imapHost: "imap.stackmail.com", imapPort: 993, smtpHost: "smtp.stackmail.com", smtpPort: 465, securityMode: "IMPLICIT_TLS", password: "" };

export default function App() {
  const { isAuthenticated, isLoading, loginWithRedirect, logout, getAccessTokenSilently, user } = useAuth0();
  const [mailboxes, setMailboxes] = useState<Mailbox[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [reviewDraft, setReviewDraft] = useState<DraftDetail | null>(null);
  const [message, setMessage] = useState("");
  const [form, setForm] = useState(emptyForm);
  const [inviteEmail, setInviteEmail] = useState("");
  const [selectedMailbox, setSelectedMailbox] = useState("");
  const [grantEmail, setGrantEmail] = useState("");
  const [grantPermission, setGrantPermission] = useState("mail:read");
  const [rotatePassword, setRotatePassword] = useState("");
  const [inviteToken, setInviteToken] = useState(() => new URLSearchParams(window.location.search).get("invite") ?? window.localStorage.getItem("upick_pending_invite") ?? "");
  const [authCheckTimedOut, setAuthCheckTimedOut] = useState(false);

  async function request(path: string, init?: RequestInit) {
    const token = await getAccessTokenSilently();
    const response = await fetch(api + path, { ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(init?.headers ?? {}) } });
    if (!response.ok) throw new Error(`${response.status}: ${await response.text()}`);
    return response.status === 204 ? null : response.json();
  }
  async function refresh() {
    try { const [boxResult, userResult, draftResult] = await Promise.all([request("/api/v1/admin/mailboxes"), request("/api/v1/admin/users"), request("/api/v1/admin/drafts")]); setMailboxes(boxResult.mailboxes); setUsers(userResult.users); setDrafts(draftResult.drafts); if (!selectedMailbox && boxResult.mailboxes[0]) setSelectedMailbox(boxResult.mailboxes[0].id); }
    catch (error) { setMessage(String(error)); }
  }
  useEffect(() => { if (isAuthenticated) void refresh(); }, [isAuthenticated]);
  useEffect(() => { if (!isLoading) return; const timer = window.setTimeout(() => setAuthCheckTimedOut(true), 4000); return () => window.clearTimeout(timer); }, [isLoading]);
  if (isLoading && !authCheckTimedOut) return <main><p>Loading…</p></main>;
  if (!isAuthenticated) return <main className="login"><h1>Upick Mail Connect</h1><p>Secure mailbox administration</p><button onClick={() => { if (inviteToken) window.localStorage.setItem("upick_pending_invite", inviteToken); void loginWithRedirect(); }}>Sign in with Auth0</button></main>;
  async function addMailbox(event: React.FormEvent) { event.preventDefault(); try { await request("/api/v1/admin/mailboxes", { method: "POST", body: JSON.stringify(form) }); setForm(emptyForm); setMessage("Mailbox added. Its password was encrypted and is never displayed again. Verify it before granting access."); await refresh(); } catch (error) { setMessage(String(error)); } }
  async function rotate(event: React.FormEvent) { event.preventDefault(); if (!selectedMailbox) return; try { await request(`/api/v1/admin/mailboxes/${selectedMailbox}/credentials`, { method: "POST", body: JSON.stringify({ password: rotatePassword }) }); setRotatePassword(""); setMessage("Password rotated and encrypted. Mailbox is pending verification."); await refresh(); } catch (error) { setMessage(String(error)); } }
  async function invite(event: React.FormEvent) { event.preventDefault(); try { const result = await request("/api/v1/admin/invitations", { method: "POST", body: JSON.stringify({ email: inviteEmail, roleKey: "employee" }) }); setInviteEmail(""); const link = `${window.location.origin}/admin/?invite=${encodeURIComponent(result.inviteToken)}`; setMessage(`Invitation created for ${result.email}. Send this one-time link securely: ${link}`); } catch (error) { setMessage(String(error)); } }
  async function grant(event: React.FormEvent) { event.preventDefault(); if (!selectedMailbox) return; try { await request(`/api/v1/admin/mailboxes/${selectedMailbox}/grants`, { method: "POST", body: JSON.stringify({ email: grantEmail, permissionKey: grantPermission }) }); setGrantEmail(""); setMessage("Mailbox access granted."); await refresh(); } catch (error) { setMessage(String(error)); } }
  async function revokeUser(id: string, email: string) { if (!window.confirm(`Remove ${email} from this company and revoke all mailbox access?`)) return; try { await request(`/api/v1/admin/users/${id}/revoke`, { method: "POST" }); setMessage(`${email} was revoked and all mailbox access was removed.`); await refresh(); } catch (error) { setMessage(String(error)); } }
  async function deleteMailbox(id: string, address: string) { if (!window.confirm(`Permanently delete ${address}, its encrypted password, and all grants?`)) return; try { await request(`/api/v1/admin/mailboxes/${id}`, { method: "DELETE" }); setSelectedMailbox(""); setMessage(`${address} was permanently deleted. You can now add it again.`); await refresh(); } catch (error) { setMessage(String(error)); } }
  async function verifyMailbox(id: string, address: string) { try { await request(`/api/v1/admin/mailboxes/${id}/verify`, { method: "POST" }); setMessage(`${address} verified successfully over read-only IMAP and is now ACTIVE.`); await refresh(); } catch (error) { setMessage(String(error)); await refresh(); } }
  async function acceptInvitation(event: React.FormEvent) { event.preventDefault(); try { await request("/api/v1/invitations/accept", { method: "POST", body: JSON.stringify({ inviteToken }) }); setInviteToken(""); window.localStorage.removeItem("upick_pending_invite"); window.history.replaceState({}, "", "/admin/"); setMessage("Invitation accepted. The company administrator can now grant you mailbox access."); } catch (error) { setMessage(String(error)); } }
  async function approveDraft(id: string) { try { await request(`/api/v1/admin/drafts/${id}/approve`, { method: "POST" }); setMessage("Draft approved. ChatGPT can now send it once it calls the send-approved-email tool."); await refresh(); } catch (error) { setMessage(String(error)); } }
  async function openDraft(id: string) { try { setReviewDraft(await request(`/api/v1/admin/drafts/${id}`)); } catch (error) { setMessage(String(error)); } }
  return <main>
    <header><div><h1>Upick Mail Connect</h1><span>{user?.email}</span></div><button className="secondary" onClick={() => logout({ logoutParams: { returnTo: window.location.origin + "/admin/" } })}>Sign out</button></header>
    {message && <p className="notice">{message}</p>}
    {inviteToken && <section><h2>Accept company invitation</h2><p className="hint">You are signed in as {user?.email}. Accept the invitation only if this is the email address the administrator invited.</p><form onSubmit={acceptInvitation}><input required type="password" value={inviteToken} onChange={e => setInviteToken(e.target.value)} placeholder="Invitation token"/><button>Accept invitation</button></form></section>}
    <section><h2>Mailboxes</h2><table><thead><tr><th>Mailbox</th><th>Provider</th><th>Status</th><th>Grants</th><th></th></tr></thead><tbody>{mailboxes.map(box => <tr key={box.id}><td>{box.address}<small>{box.label}</small></td><td>{box.provider_key}</td><td><span className={`status ${box.status.toLowerCase()}`}>{box.status}</span></td><td>{box.grant_count}</td><td>{box.status !== "ACTIVE" && <button onClick={() => void verifyMailbox(box.id, box.address)}>Verify IMAP</button>} <button className="danger" onClick={() => void deleteMailbox(box.id, box.address)}>Delete mailbox</button></td></tr>)}</tbody></table></section>
    <section><h2>Add mailbox</h2><p className="hint">Credentials are sent over HTTPS and encrypted immediately. They are never returned to the browser.</p><form onSubmit={addMailbox}><input required placeholder="Label" value={form.label} onChange={e => setForm({...form,label:e.target.value})}/><input required type="email" placeholder="Mailbox address" value={form.address} onChange={e => setForm({...form,address:e.target.value})}/><input required placeholder="IMAP host" value={form.imapHost} onChange={e => setForm({...form,imapHost:e.target.value})}/><input required placeholder="SMTP host" value={form.smtpHost} onChange={e => setForm({...form,smtpHost:e.target.value})}/><input required type="password" autoComplete="new-password" placeholder="Mailbox password" value={form.password} onChange={e => setForm({...form,password:e.target.value})}/><button>Add and encrypt mailbox</button></form></section>
    <section><h2>Rotate mailbox password</h2><form onSubmit={rotate}><select required value={selectedMailbox} onChange={e => setSelectedMailbox(e.target.value)}><option value="">Select mailbox</option>{mailboxes.map(box => <option key={box.id} value={box.id}>{box.address}</option>)}</select><input required type="password" autoComplete="new-password" placeholder="New mailbox password" value={rotatePassword} onChange={e => setRotatePassword(e.target.value)}/><button>Rotate password</button></form></section>
    <section><h2>Employees</h2><table><thead><tr><th>Email</th><th>Role</th><th>Status</th><th></th></tr></thead><tbody>{users.map(item => <tr key={item.id}><td>{item.email}</td><td>{item.role_key}</td><td>{item.status}</td><td>{item.email !== user?.email && item.status !== "REVOKED" && <button className="danger" onClick={() => void revokeUser(item.id, item.email)}>Remove access</button>}</td></tr>)}</tbody></table><form onSubmit={invite}><input required type="email" placeholder="Employee email" value={inviteEmail} onChange={e => setInviteEmail(e.target.value)}/><button>Invite employee</button></form></section>
    <section><h2>Grant mailbox access</h2><p className="hint">The employee must accept the invitation first.</p><form onSubmit={grant}><select required value={selectedMailbox} onChange={e => setSelectedMailbox(e.target.value)}><option value="">Select mailbox</option>{mailboxes.map(box => <option key={box.id} value={box.id}>{box.address}</option>)}</select><input required type="email" placeholder="Employee email" value={grantEmail} onChange={e => setGrantEmail(e.target.value)}/><select value={grantPermission} onChange={e => setGrantPermission(e.target.value)}><option value="mail:read">Read emails</option><option value="mail:write">Draft/write access</option></select><button>Grant access</button></form></section>
    <section><h2>Pending approvals</h2><p className="hint">Open a draft to review its exact recipients, subject, and body before approving.</p><table><thead><tr><th>Owner</th><th>Mailbox</th><th>Recipients</th><th>Subject</th><th>Status</th><th></th></tr></thead><tbody>{drafts.map(draft => <tr key={draft.id}><td>{draft.owner_email}</td><td>{draft.mailbox}</td><td>{draft.to_json}</td><td>{draft.subject}</td><td>{draft.status}</td><td>{draft.status === "AWAITING_APPROVAL" && <button onClick={() => void openDraft(draft.id)}>Review</button>}</td></tr>)}</tbody></table>{reviewDraft && <div className="review"><h3>Review email</h3><p><strong>From mailbox:</strong> {reviewDraft.mailbox}</p><p><strong>To:</strong> {reviewDraft.to.join(", ")}</p>{reviewDraft.cc.length > 0 && <p><strong>Cc:</strong> {reviewDraft.cc.join(", ")}</p>}<p><strong>Subject:</strong> {reviewDraft.subject}</p><pre>{reviewDraft.body}</pre><button onClick={() => void approveDraft(reviewDraft.id)}>Approve exact email</button> <button className="secondary" onClick={() => setReviewDraft(null)}>Close</button></div>}</section>
  </main>;
}
