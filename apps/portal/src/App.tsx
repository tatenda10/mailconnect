import { useAuth0 } from "@auth0/auth0-react";
import { useEffect, useState } from "react";

type Mailbox = { id: string; label: string; address: string; provider_key: string; status: string; grant_count: number };
const api = "";

export default function App() {
  const { isAuthenticated, isLoading, loginWithRedirect, logout, getAccessTokenSilently, user } = useAuth0();
  const [mailboxes, setMailboxes] = useState<Mailbox[]>([]);
  const [message, setMessage] = useState("");
  const [form, setForm] = useState({ label: "", address: "", providerKey: "stackmail", imapHost: "imap.stackmail.com", imapPort: 993, smtpHost: "smtp.stackmail.com", smtpPort: 465, securityMode: "IMPLICIT_TLS" });

  async function request(path: string, init?: RequestInit) {
    const token = await getAccessTokenSilently();
    const response = await fetch(api + path, { ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(init?.headers ?? {}) } });
    if (!response.ok) throw new Error(`${response.status}: ${await response.text()}`);
    return response.status === 204 ? null : response.json();
  }
  async function refresh() { try { setMailboxes((await request("/api/v1/admin/mailboxes")).mailboxes); } catch (error) { setMessage(String(error)); } }
  useEffect(() => { if (isAuthenticated) void refresh(); }, [isAuthenticated]);
  if (isLoading) return <main><p>Loading…</p></main>;
  if (!isAuthenticated) return <main className="login"><h1>Upick Mail Connect</h1><p>Secure mailbox administration</p><button onClick={() => loginWithRedirect()}>Sign in with Auth0</button></main>;
  async function addMailbox(event: React.FormEvent) { event.preventDefault(); try { await request("/api/v1/admin/mailboxes", { method: "POST", body: JSON.stringify(form) }); setMessage("Mailbox added as PENDING. Enter credentials through the secure onboarding command."); await refresh(); } catch (error) { setMessage(String(error)); } }
  return <main><header><div><h1>Upick Mail Connect</h1><span>{user?.email}</span></div><button className="secondary" onClick={() => logout({ logoutParams: { returnTo: window.location.origin + "/admin/" } })}>Sign out</button></header><section><h2>Mailboxes</h2>{message && <p className="notice">{message}</p>}<table><thead><tr><th>Mailbox</th><th>Provider</th><th>Status</th><th>Grants</th></tr></thead><tbody>{mailboxes.map((box) => <tr key={box.id}><td>{box.address}<small>{box.label}</small></td><td>{box.provider_key}</td><td><span className={`status ${box.status.toLowerCase()}`}>{box.status}</span></td><td>{box.grant_count}</td></tr>)}</tbody></table></section><section><h2>Add mailbox</h2><form onSubmit={addMailbox}><input required placeholder="Label" value={form.label} onChange={e => setForm({...form,label:e.target.value})}/><input required type="email" placeholder="Mailbox address" value={form.address} onChange={e => setForm({...form,address:e.target.value})}/><input required placeholder="IMAP host" value={form.imapHost} onChange={e => setForm({...form,imapHost:e.target.value})}/><input required placeholder="SMTP host" value={form.smtpHost} onChange={e => setForm({...form,smtpHost:e.target.value})}/><button>Add pending mailbox</button></form></section></main>;
}
