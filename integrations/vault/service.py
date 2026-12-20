"""Owner-only KDBX storage. No network, no retained unlock key, no plaintext export."""
import base64
import io
import json
import os
import re
import secrets
import signal
import socketserver
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from pykeepass import PyKeePass, create_database
import pyotp

root = Path('/vault')
sock = Path('/run/atc-tools/vault.sock')
os.umask(0o077)
sock.unlink(missing_ok=True)

def files():
    return [p for p in root.glob('*.kdbx') if re.fullmatch('[0-9a-f]{32}\\.kdbx',p.name) and p.is_file() and not p.is_symlink()]

def operate(b):
    op = b['op']
    dbs = files()
    if op == 'list':
        return {'databases':[{'id':p.name,'size':p.stat().st_size,'created':int(p.stat().st_mtime*1000)} for p in dbs]}
    if op in ('import','create'):
        if len(dbs) >= 12:
            raise ValueError()
        path = root / (secrets.token_hex(16)+'.kdbx')
    else:
        path = next(p for p in dbs if p.name == b['id'])
    if op == 'export':
        return {'data':base64.b64encode(path.read_bytes()).decode()}
    if op == 'remove':
        path.unlink()
        return {'removed':True}
    password = b['master']
    if not isinstance(password,str) or not 1<=len(password)<=1024:
        raise ValueError()
    key = io.BytesIO(base64.b64decode(b['keyfile'],validate=True)) if b.get('keyfile') else None
    if op == 'import':
        raw = base64.b64decode(b['data'],validate=True)
        if len(raw)>16*1024**2 or not raw.startswith(bytes.fromhex('03d9a29a67fb4bb5')):
            raise ValueError()
        db = PyKeePass(io.BytesIO(raw),password=password,keyfile=key)
    elif op == 'create':
        if len(password)<14: raise ValueError()
        dest = io.BytesIO()
        db = create_database(dest,password=password,keyfile=key)
        raw = dest.getvalue()
    else:
        db = PyKeePass(str(path),password=password,keyfile=key)
    if op == 'add':
        title,login,secret = b['label'],b['login'],b['password']
        if not all(isinstance(v,str) and 0<len(v)<=2048 for v in [title,login,secret]):
            raise ValueError()
        entry = db.add_entry(db.root_group,title,login,secret)
        if b.get('totp'):
            totp = pyotp.TOTP(b['totp'].strip().replace(' ',''))
            totp.now()
            entry.otp = totp.provisioning_uri(name=login,issuer_name=title)
        out = io.BytesIO()
        db.save(out)
        raw = out.getvalue()
    if op in ['add','create','import']:
        if len(raw)>16*1024**2: raise ValueError()
        tmp = path.with_suffix('.tmp')
        try:
            with tmp.open('xb') as f:
                f.write(raw)
                f.flush()
                os.fsync(f.fileno())
            tmp.replace(path)
        finally:
            tmp.unlink(missing_ok=True)
    elif op!='inspect':
        raise ValueError()
    return {'id':path.name,'entries':len(db.entries),'totp':sum(bool(e.otp) for e in db.entries)}

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def do_POST(self):
        try:
            n=int(self.headers['Content-Length'])
            if self.path!='/' or not 0<n<=25*1024**2: raise ValueError()
            answer=json.dumps(operate(json.loads(self.rfile.read(n)))).encode()
            self.send_response(200)
        except Exception:
            answer=b'{"error":"vault_unavailable"}'
            self.send_response(400)
        self.send_header('Content-Length',str(len(answer)))
        self.end_headers()
        self.wfile.write(answer)

def exit_service():
    sock.unlink(missing_ok=True)
    raise SystemExit(0)

with socketserver.UnixStreamServer(str(sock),Handler) as server:
    signal.signal(signal.SIGTERM, lambda *_: exit_service())
    server.serve_forever()
