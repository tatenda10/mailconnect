import os
os.environ["no_proxy"]="*"
import asyncio, sys, time, subprocess
from unittest.mock import MagicMock
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from mcp.client.streamable_http import streamable_http_client
import manager as g
async def test(transport):
    async with transport as pipes:
        async with ClientSession(*pipes[:2]) as s:
            await s.initialize()
            print([t.name for t in (await s.list_tools()).tools])
            assert not (await s.call_tool('list_mailboxes',{})).isError
async def main():
    await test(stdio_client(StdioServerParameters(command=sys.executable,args=['manager.py'])))
    p=subprocess.Popen([sys.executable,'manager.py','http'],stdout=subprocess.PIPE,text=True)
    try:
        url=p.stdout.readline().split()[-1]
        await asyncio.sleep(1)
        await test(streamable_http_client(url))
    finally:
        p.terminate()
        p.wait()
asyncio.run(main())
user="test@example.org"
g.accounts=lambda:{user:['a','b',465]}
g.password=lambda u:'fake'
import re,tempfile
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock
tmp=tempfile.TemporaryDirectory()
g.home=g.Path(tmp.name)
g.smtp=MagicMock()
client=g.smtp.return_value
client.send_message.return_value={}
g.connection=MagicMock()
c=g.connection.return_value.__enter__.return_value
c.list.return_value=('OK',[b'(\\Sent) "/" "Sent Items"',b'() "/" Drafts',b'() "/" INBOX'])
c.select.return_value=('OK',[b'0'])
c.uid.return_value=('OK',[b''])
c.append.return_value=('OK',[b'Done'])
c.status.return_value=('OK',[b'INBOX (MESSAGES 5 UNSEEN 2)'])
assert g.list_folders(user)[0]['total']==5
g.windows=MagicMock(return_value=False)
ctx=MagicMock()
ctx.session.client_params.capabilities.elicitation=None
def draft():
    return g.draft_email(user,'Body','a@example.org','Test',bcc='z@example.org')['draft_id']
def send(k):
    return asyncio.run(g.request_send(k,ctx))
k=draft()
assert 'No send' in send(k)
g.windows.assert_called_once()
assert 'used' in send(k)
ctx.session.client_params.capabilities.elicitation=NS(form={},url=None)
ctx.elicit=AsyncMock(return_value=NS(action='decline'))
assert 'No send' in send(draft())
ctx.elicit=AsyncMock(return_value=NS(action='accept',data=NS(confirmation='wrong')))
assert 'No send' in send(draft())
k=draft()
g.pending[k]=(0,*g.pending[k][1:])
assert 'No send' in send(k)
g.smtp.assert_not_called()
async def answer(message,schema):
    return NS(action='accept',data=schema(confirmation=re.search(r'Enter (\d+)',message)[1]))
ctx.elicit=answer
k=draft()
assert 'Drafts' in g.save_draft(k)
assert 'Copy in Sent Items' in send(k)
assert 'used' in send(k)
client.send_message.assert_called_once()
assert b'Bcc: z@example.org' in c.append.call_args.args[3]
c.append.side_effect=OSError()
assert 'unverified' in send(draft())
assert client.send_message.call_count==2
client.send_message.return_value={'a@example.org':(550,'No')}
assert 'Refused: a@example.org' in send(draft())
client.send_message.side_effect=TimeoutError()
assert 'uncertain' in send(draft())
assert client.send_message.call_count==4
g.inbox=lambda user,folder,action,write=False:action(c,'123')
c.uid.return_value=('OK',[b'1 2 3'])
assert g.count_email(user,since='2026-01-01',recipient='a@example.org')==3
assert '01-Jan-2026' in c.uid.call_args.args
g.fetch=lambda *args:g.email.message_from_bytes(b'From: someone@example.org\nTo: me@example.org\nSubject: Hi\nMessage-ID: <a@b>\n\ntext',policy=g.email.policy.default)
r=g.search_email(user)[0]['ref']
try: g.message(user,'Other',r)
except ValueError: pass
else: raise AssertionError('wrong folder accepted')
assert g.draft_email(user,'Hello',reply_ref=r)['to']=='someone@example.org'
assert 'text' in g.draft_email(user,'Note','x@example.org',forward_ref=r)['body']
assert len(g.find_replies(user,'INBOX',r,'Sent'))==3
assert 'accepted' in asyncio.run(g.manage_email(user,'INBOX',r,'flag',ctx))
assert c.uid.call_args.args[0]=='STORE'
c.capabilities=('MOVE',)
assert 'accepted' in asyncio.run(g.manage_email(user,'INBOX',r,'move',ctx,'Drafts'))
assert c.uid.call_args.args[0]=='MOVE'
print('Mock tests passed')
