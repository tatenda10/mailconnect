import email, email.policy, getpass, imaplib, json, os, re, secrets, smtplib, ssl, sys, threading, time
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
from pathlib import Path
from mcp.server.fastmcp import FastMCP

home = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "GetHostEmail"
config = home / "accounts.json"
service = "GetHost Email Manager"
mcp = FastMCP(service, host="127.0.0.1", port=8765, stateless_http=True, json_response=True)
pending = {}
lock = threading.Lock()

def vault():
    from keyring.backends.Windows import WinVaultKeyring
    return WinVaultKeyring()

def accounts():
    return json.loads(config.read_text()) if config.exists() else {}

def address(s):
    if not re.fullmatch(r"[A-Za-z0-9_+.-]+@[A-Za-z0-9.-]+", s):
        raise ValueError("Use one plain email address")
    return s

def setup():
    home.mkdir(parents=True, exist_ok=True)
    a = accounts()
    user = address(input("Mailbox [tatenda@upick.co.zw] - press Enter to use this: ").strip() or "tatenda@upick.co.zw")
    if user.lower().endswith("@upick.co.zw"):
        host,out,port = "imap.stackmail.com","smtp.stackmail.com",465
        print("Using imap.stackmail.com:993 and smtp.stackmail.com:465 (TLS)")
    else:
        host = input("Verified incoming IMAP TLS hostname (993): ").strip()
        out = input("Verified outgoing SMTP hostname: ").strip() or host
        port = int(input("SMTP port 465 TLS or 587 STARTTLS [465]: ") or 465)
    if port not in (465,587) or not all(re.fullmatch('[a-zA-Z0-9.-]+', h) for h in (host,out)):
        raise ValueError("Invalid mail settings")
    password = getpass.getpass("Mailbox password: ")
    with imaplib.IMAP4_SSL(host,993,ssl_context=ssl.create_default_context(),timeout=25) as c:
        c.login(user,password)
    with smtp(out,port) as c:
        c.login(user,password)
    vault().set_password(service,user,password)
    a[user] = [host,out,port]
    tmp = config.with_suffix(".tmp")
    tmp.write_text(json.dumps(a))
    tmp.replace(config)
    print("Both logins verified and saved.")

def smtp(host,port):
    ctx = ssl.create_default_context()
    if port == 465:
        return smtplib.SMTP_SSL(host,465,timeout=25,context=ctx)
    c = smtplib.SMTP(host,587,timeout=25)
    c.starttls(context=ctx)
    return c

def password(user):
    p = vault().get_password(service,user)
    if not p:
        raise ValueError("Run setup again")
    return p

def check(result):
    if result[0] != "OK":
        raise ValueError("IMAP request failed")
    return result[1]

def inbox(user,folder,action,write=False):
    host = accounts()[user][0]
    if not validfolder(folder):
        raise ValueError("Unsupported folder name")
    with imaplib.IMAP4_SSL(host,993,ssl_context=ssl.create_default_context(),timeout=25) as c:
        c.login(user,password(user))
        check(c.select('"'+folder+'"', readonly=not write))
        return action(c,c.response("UIDVALIDITY")[1][0].decode())

def fetch(c,uid,headers=False):
    q = "BODY.PEEK[HEADER.FIELDS (FROM TO CC DATE MESSAGE-ID IN-REPLY-TO REFERENCES)]" if headers else "BODY.PEEK[]"
    if not headers:
        size = check(c.uid("FETCH",uid,"(RFC822.SIZE)"))[0]
        if not size or int(re.search(rb"RFC822.SIZE (\d+)", size)[1]) > 32000000:
            raise ValueError("Missing message or over 32 MB")
    data = check(c.uid("FETCH",uid,"("+q+")"))
    return email.message_from_bytes(next(x[1] for x in data if isinstance(x,tuple)),policy=email.policy.default)

import asyncio, datetime, hashlib
from mcp.server.fastmcp import Context
from mcp.types import ToolAnnotations
from pydantic import BaseModel, Field

read = ToolAnnotations(readOnlyHint=True, destructiveHint=False)
write = ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=False)
def validfolder(s):
    return bool(re.fullmatch(r'[ -~]{1,240}',s)) and not any(x in s for x in '"\\*%')

def connection(user):
    c=imaplib.IMAP4_SSL(accounts()[user][0],993,ssl_context=ssl.create_default_context(),timeout=25)
    try:
        c.login(user,password(user))
        return c
    except Exception:
        c.shutdown()
        raise

def folders(c):
    rows=[]
    for line in check(c.list()):
        if not isinstance(line,bytes): continue
        match=re.fullmatch(r'\((.*?)\) (?:NIL|"[^"]*") (.+)',line.decode('ascii','replace'))
        if not match: continue
        flags,name=match.groups()
        name=name.strip('"')
        if validfolder(name) and '\\noselect' not in flags.lower():
            rows.append((name,flags.lower().split()))
    return rows

def special(c,role):
    rows=folders(c)
    for name,flags in rows:
        if '\\'+role in flags: return name
    choices={'sent':['sent','sent items','sent mail'],'drafts':['drafts'],'trash':['trash','deleted items','bin'],'archive':['archive'],'junk':['junk','spam']}[role]
    for label in choices:
        for name,_ in rows:
            if name.lower() in (label,'inbox.'+label,'inbox/'+label): return name
    raise ValueError('No matching folder. Check list_folders.')

@mcp.tool(annotations=read)
def list_mailboxes() -> list[str]:
    """List configured GetHost email addresses."""
    return list(accounts())

@mcp.tool(annotations=read)
def list_folders(mailbox:str) -> list[dict]:
    """Selectable folders with total messages and unread counts. Sent totals count stored copies only."""
    with connection(mailbox) as c:
        rows=[]
        for name,flags in folders(c):
            status,data=c.status('"'+name+'"','(MESSAGES UNSEEN)')
            counts=dict(re.findall(r'(MESSAGES|UNSEEN) (\d+)',data[-1].decode())) if status=='OK' else {}
            rows.append(dict(folder=name,flags=flags,total=int(counts['MESSAGES']) if 'MESSAGES' in counts else None,unread=int(counts['UNSEEN']) if 'UNSEEN' in counts else None))
        return rows

def quoted(value):
    if not re.fullmatch('[ -~]{1,400}',value): raise ValueError('Use printable ASCII search terms')
    return '"'+value.replace('\\','\\\\').replace('"','\\"')+'"'

def datearg(value):
    d=datetime.date.fromisoformat(value)
    return f"{d.day:02d}-{'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split()[d.month-1]}-{d.year}"

def criteria(query,sender,recipient,subject,since,before,unread,flagged):
    args=['ALL']
    if unread: args.append('UNSEEN')
    if flagged: args.append('FLAGGED')
    for field,value in [('TEXT',query),('FROM',sender),('SUBJECT',subject)]:
        if value: args.extend([field,quoted(value)])
    if recipient: args.extend(['OR','TO',quoted(recipient),'CC',quoted(recipient)])
    if since: args.extend(['SINCE',datearg(since)])
    if before: args.extend(['BEFORE',datearg(before)])
    return args

def ids(c,args):
    return check(c.uid('SEARCH',None,*args))[0].split()[::-1]

def refcode(user,folder,v,uid):
    tag=hashlib.sha256((user+'\0'+folder+'\0'+v).encode()).hexdigest()[:16]
    return tag+'-'+str(uid)

def unpack(user,folder,v,ref):
    uid=ref.split('-')[-1]
    if not re.fullmatch('[1-9][0-9]*',uid) or refcode(user,folder,v,uid)!=ref:
        raise ValueError('Search again in this mailbox and folder for a fresh reference')
    return uid

def message(user,folder,ref):
    return inbox(user,folder,lambda c,v:fetch(c,unpack(user,folder,v,ref)))

@mcp.tool(annotations=read)
def count_email(mailbox:str,folder:str='INBOX',query:str='',sender:str='',recipient:str='',subject:str='',since:str='',before:str='',unread:bool=False,flagged:bool=False)->int:
    """Count all matching stored messages. Use YYYY-MM-DD inclusive since and exclusive before by IMAP internal date."""
    args=criteria(query,sender,recipient,subject,since,before,unread,flagged)
    return inbox(mailbox,folder,lambda c,v:len(ids(c,args)))

@mcp.tool(annotations=read)
def search_email(mailbox:str,query:str='',folder:str='INBOX',unread:bool=False,limit:int=10,offset:int=0,sender:str='',recipient:str='',subject:str='',since:str='',before:str='',flagged:bool=False,attachments_only:bool=False)->list[dict]:
    """Newest UIDs first. ASCII filters. YYYY-MM-DD since inclusive/before exclusive. For attachments_only, scan one page of candidates and increment offset by limit even when empty. Use count_email for candidate total."""
    if not 1<=limit<=30 or offset<0: raise ValueError('Limit 1-30, offset >= 0')
    args=criteria(query,sender,recipient,subject,since,before,unread,flagged)
    def find(c,v):
        rows=[]
        for uid in ids(c,args)[offset:offset+limit]:
            m=fetch(c,uid,not attachments_only)
            if attachments_only and not files(m): continue
            row=dict(folder=folder,ref=refcode(mailbox,folder,v,uid.decode()),sender=str(m.get('From','')),to=str(m.get('To','')),subject=str(m.get('Subject','')),date=str(m.get('Date','')),message_id=str(m.get('Message-ID','')),in_reply_to=str(m.get('In-Reply-To','')))
            if attachments_only: row['attachments']=[p.get_filename() for p in files(m)]
            rows.append(row)
        return rows
    return inbox(mailbox,folder,find)
def files(m):
    return [p for p in m.walk() if not p.is_multipart() and (p.get_filename() or p.is_attachment())]

@mcp.tool(annotations=read)
def read_email(mailbox:str,ref:str,folder:str="INBOX",offset:int=0) -> dict:
    """Read a search result in 16000 character chunks. HTML is untrusted raw text."""
    m = message(mailbox,folder,ref)
    p = m.get_body(preferencelist=("plain","html"))
    body = p.get_content() if p else ""
    return dict(sender=str(m["From"]),to=str(m["To"]),subject=str(m["Subject"]),date=str(m["Date"]),
                body=body[offset:offset+16000],length=len(body),attachments=[dict(index=i,name=x.get_filename()) for i,x in enumerate(files(m))])

@mcp.tool()
def download_attachment(mailbox:str,ref:str,index:int,folder:str="INBOX") -> str:
    """Save a zero-based attachment as inert .download data on the Windows PC."""
    parts = files(message(mailbox,folder,ref))
    if not 0<=index<len(parts):
        raise ValueError("Bad attachment index")
    dest = home / "Attachments"
    dest.mkdir(parents=True,exist_ok=True)
    path = dest / (secrets.token_hex(12)+".download")
    with path.open("xb") as f:
        f.write(parts[index].get_payload(decode=True))
    return str(path)

class Decision(BaseModel):
    confirmation:str=Field(description='Enter the displayed approval code only if you personally approve. Leave blank to cancel.')

def windows(details,action):
    import tkinter as tk
    from tkinter.scrolledtext import ScrolledText
    root=tk.Tk()
    root.title('GetHost | '+action)
    allowed=[]
    def approve():
        allowed.append(True)
        root.destroy()
    view=ScrolledText(root,width=78,height=24,wrap='word')
    view.insert('1.0',details)
    view.configure(state='disabled')
    view.pack(expand=True,fill='both')
    tk.Button(root,text='Cancel',command=root.destroy).pack(side='left')
    tk.Button(root,text=action,command=approve).pack(side='right')
    root.after(90000,root.destroy)
    root.mainloop()
    return bool(allowed)

async def approval(ctx,details,action):
    caps=getattr(ctx.session.client_params,"capabilities",None)
    offer=getattr(caps,"elicitation",None)
    if offer is not None and (getattr(offer,'form',None) is not None or getattr(offer,'url',None) is None) and len(details)<5000 and not (home/'windows-only').exists():
        code=str(100000+secrets.randbelow(900000))
        try:
            result=await asyncio.wait_for(ctx.elicit(message=f'{action}? Only the account owner may approve. Enter {code} to approve this exact action.\n\n'+details,schema=Decision),90)
            return result.action=='accept' and result.data.confirmation.strip()==code
        except Exception:
            return False
    return windows(details,action)

def pick():
    import tkinter as tk
    from tkinter import filedialog
    root=tk.Tk()
    root.withdraw()
    try:
        paths=filedialog.askopenfilenames(parent=root,title='Select attachments for this draft only')
    finally: root.destroy()
    if not paths: raise ValueError('Attachment selection cancelled')
    parts=[]
    remaining=12_000_000
    for name in paths:
        p=Path(name)
        if not p.is_file() or not p.name.isprintable(): raise ValueError('Invalid file')
        with p.open('rb') as f: data=f.read(remaining+1)
        remaining-=len(data)
        if remaining<0: raise ValueError('12 MB total attachment limit')
        parts.append((p.name,data))
    return parts

def addresses(text):
    return [address(x.strip()) for x in text.split(',') if x.strip()]

@mcp.tool()
def draft_email(mailbox:str,body:str,to:str='',subject:str='',reply_ref:str='',folder:str='INBOX',cc:str='',bcc:str='',reply_all:bool=False,forward_ref:str='',choose_files:bool=False)->dict:
    """Prepare a 15-minute draft. Comma-separated plain addresses. Forward quotes text only. choose_files opens Windows picker. Show exact preview and never approve for the user."""
    servers=accounts()[mailbox]
    mid=''
    if reply_ref and forward_ref: raise ValueError('Choose reply or forward')
    if reply_all and not reply_ref: raise ValueError('Reply reference required')
    if reply_ref or forward_ref:
        m=message(mailbox,folder,reply_ref or forward_ref)
        subject=str(m.get('Subject',''))
        if reply_ref:
            targets=(m['Reply-To'] or m['From']).addresses
            if len(targets)!=1: raise ValueError('Ambiguous reply address')
            to=targets[0].addr_spec
            if reply_all:
                extras=[a.addr_spec for h in ('To','Cc') for header in m.get_all(h,[]) for a in header.addresses if a.addr_spec.lower() not in (mailbox.lower(),to.lower())]
                cc=','.join(dict.fromkeys(addresses(cc)+extras))
            if not subject.lower().startswith('re:'): subject='Re: '+subject
            mid=str(m.get('Message-ID',''))
            if not re.fullmatch(r'<[!-;=?-~]+>',mid): mid=''
        else:
            p=m.get_body(preferencelist=('plain',))
            if not p: raise ValueError('Forward requires plain text. Compose a summary instead.')
            body+=f"\n\n----- Forwarded message -----\nFrom: {m['From']}\nDate: {m['Date']}\nSubject: {subject}\n\n"+p.get_content()
            subject='Fwd: '+subject
    body=body.replace('\r\n','\n')
    address(mailbox)
    dest,copy,hidden=map(addresses,(to,cc,bcc))
    recipients=dest+copy+hidden
    if not dest or len(recipients)>50 or len(set(x.lower() for x in recipients))!=len(recipients):
        raise ValueError('Need a To recipient and up to 50 unique recipients')
    if not body.strip() or len(body)>30000 or len(subject)>400 or not subject.isprintable() or any(not x.isprintable() and x not in '\n\t' for x in body):
        raise ValueError('Check draft length or control characters')
    parts=pick() if choose_files else []
    preview=dict(sender=mailbox,to=', '.join(dest),cc=', '.join(copy),bcc=', '.join(hidden),subject=subject,attachments=[f'{name} ({len(data)} bytes)' for name,data in parts],body=body)
    key=secrets.token_hex(16)
    with lock:
        now=time.monotonic()
        for k in list(pending):
            if pending[k][0]<now: del pending[k]
        if len(pending)>=20: raise ValueError('Too many pending drafts')
        pending[key]=(now+900,servers,preview,parts,mid,recipients)
    return dict(draft_id=key,**preview)

def compose(d,parts,mid):
    m=EmailMessage(policy=email.policy.SMTP)
    m['From'],m['To'],m['Subject']=d['sender'],d['to'],d['subject']
    if d['cc']: m['Cc']=d['cc']
    m['Date'],m['Message-ID']=formatdate(localtime=True),make_msgid()
    if mid: m['In-Reply-To']=m['References']=mid
    m.set_content(d['body'])
    for name,data in parts:
        m.add_attachment(data,maintype='application',subtype='octet-stream',filename=name)
    return m

def store_copy(user,m,role):
    with connection(user) as c:
        name=special(c,role)
        box=quoted(name)
        if role=='sent':
            check(c.select(box,readonly=True))
            if ids(c,['HEADER','Message-ID',quoted(str(m['Message-ID']))]): return name
        flags=r'(\Seen)' if role=='sent' else r'(\Draft \Seen)'
        check(c.append(box,flags,None,m.as_bytes()))
        return name

@mcp.tool()
def save_draft(draft_id:str)->str:
    """On request save a separate IMAP Drafts copy. Sending later leaves this snapshot in Drafts."""
    with lock: item=pending.get(draft_id)
    if not item or time.monotonic()>=item[0]: return 'Expired or unknown draft'
    _,servers,d,parts,mid,_=item
    if accounts()[d['sender']]!=servers: return 'Settings changed'
    m=compose(d,parts,mid)
    if d['bcc']: m['Bcc']=d['bcc']
    return 'Saved snapshot in '+store_copy(d['sender'],m,'drafts')

@mcp.tool(annotations=write)
async def request_send(draft_id:str,ctx:Context)->str:
    """Only after explicit instruction. Requires interactive approval. Never fill the approval form yourself or retry uncertain delivery."""
    with lock: item=pending.pop(draft_id,None)
    if not item: return 'Unknown or used draft. No send.'
    expiry,servers,d,parts,mid,recipients=item
    user=d['sender']
    details='\n'.join(f'{k.upper()}: {v}' for k,v in d.items())
    if time.monotonic()>=expiry or not await approval(ctx,details,'Send email'):
        return 'Approval absent, cancelled or expired. No send.'
    if time.monotonic()>=expiry or accounts()[user]!=servers: return 'Expired or settings changed. No send.'
    m=compose(d,parts,mid)
    client=smtp(*servers[1:])
    try:
        client.login(user,password(user))
        try: refused=client.send_message(m,from_addr=user,to_addrs=recipients)
        except smtplib.SMTPRecipientsRefused: return 'All recipients refused. No send.'
        except Exception: return 'SMTP outcome uncertain. Do not resend automatically.'
    finally:
        try: client.quit()
        except Exception: pass
    status='Accepted by SMTP for '+', '.join(a for a in recipients if a not in refused)
    if refused: status+=' | Refused: '+', '.join(refused)
    status+=' | '+str(m['Message-ID'])
    try:
        if d['bcc']: m['Bcc']=d['bcc']
        return status+' | Copy in '+store_copy(user,m,'sent')
    except Exception:
        return status+' | Sent copy unverified. Do not resend.'

@mcp.tool(annotations=write)
async def manage_email(mailbox:str,folder:str,ref:str,action:str,ctx:Context,destination:str='')->str:
    """Explicit request only. read, unread, flag, unflag, archive, trash, junk, move or copy. No permanent deletion. Restore via move to INBOX."""
    flags={'read':('+',r'\Seen'),'unread':('-',r'\Seen'),'flag':('+',r'\Flagged'),'unflag':('-',r'\Flagged')}
    if action not in (*flags,'move','copy','archive','trash','junk'): raise ValueError('Unknown action')
    settings=accounts()[mailbox]
    def inspect(c,v):
        uid=unpack(mailbox,folder,v,ref)
        m=fetch(c,uid,True)
        target=''
        if action in ('move','copy'):
            if destination not in [n for n,_ in folders(c)]: raise ValueError('Choose an existing folder')
            target=destination
        elif action not in flags: target=special(c,action)
        if target==folder: raise ValueError('Already in folder')
        return target,f"{mailbox} / {folder} / {ref}\nFrom: {m['From']}\nSubject: {m['Subject']}\nDate: {m['Date']}\nDestination: {target}"
    target,details=inbox(mailbox,folder,inspect)
    if not await approval(ctx,details,action): return 'Cancelled. No change.'
    if accounts()[mailbox]!=settings: return 'Settings changed. No change.'
    def apply(c,v):
        uid=unpack(mailbox,folder,v,ref)
        fetch(c,uid,True)
        if action in flags:
            sign,flag=flags[action]
            check(c.uid('STORE',uid,sign+'FLAGS.SILENT','('+flag+')'))
        elif action=='copy': check(c.uid('COPY',uid,quoted(target)))
        else:
            if 'MOVE' not in c.capabilities: raise ValueError('Server lacks MOVE. No change.')
            check(c.uid('MOVE',uid,quoted(target)))
        return 'IMAP accepted '+action+' '+target
    return inbox(mailbox,folder,apply,True)
@mcp.tool(annotations=write)
async def create_folder(mailbox:str,name:str,ctx:Context)->str:
    """Create a named folder after approval. No rename or deletion."""
    if not validfolder(name) or name!=name.strip() or name.upper()=='INBOX': raise ValueError('Invalid folder')
    settings=accounts()[mailbox]
    if not await approval(ctx,mailbox+' / '+name,'Create folder'): return 'Cancelled'
    if settings!=accounts()[mailbox]: return 'Settings changed'
    with connection(mailbox) as c: check(c.create(quoted(name)))
    return 'Created '+name

@mcp.tool(annotations=read)
def find_replies(mailbox:str,folder:str,ref:str,search_folder:str='')->list[dict]:
    """Find stored replies referencing this Message-ID, default Sent. Missing headers or copies can hide replies. Never infer absence with certainty."""
    mid=str(message(mailbox,folder,ref).get('Message-ID',''))
    if not mid: raise ValueError('No Message-ID. Search by subject or recipient.')
    if not search_folder:
        with connection(mailbox) as c: search_folder=special(c,'sent')
    def find(c,v):
        hits=ids(c,['OR','HEADER','In-Reply-To',quoted(mid),'HEADER','References',quoted(mid)])
        rows=[]
        for uid in hits[:30]:
            m=fetch(c,uid,True)
            rows.append(dict(folder=search_folder,ref=refcode(mailbox,search_folder,v,uid.decode()),date=str(m.get('Date','')),subject=str(m.get('Subject','')),sender=str(m.get('From','')),to=str(m.get('To',''))))
        return rows
    return inbox(mailbox,search_folder,find)

if __name__=="__main__":
    mode = sys.argv[1:] or ["stdio"]
    if mode==["setup"]:
        setup()
    elif mode==["http"]:
        token = secrets.token_urlsafe(32)
        mcp.settings.streamable_http_path = "/"+token+"/mcp"
        print("Private tunnel target http://127.0.0.1:8765/"+token+"/mcp",flush=True)
        mcp.run(transport="streamable-http")
    elif mode==["stdio"]:
        mcp.run()
