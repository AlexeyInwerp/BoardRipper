#!/usr/bin/env python3
"""Small client for BoardRipper's MCP server (Streamable HTTP at /api/mcp).

Standard library only. Usable as a command and as a module.

    export BOARDRIPPER_MCP_URL=http://localhost:1336/api/mcp     # default
    export BOARDRIPPER_MCP_TOKEN=<bearer from Settings ▸ Integrations>
    # or: BOARDRIPPER_MCP_TOKEN_FILE=~/.config/boardripper/mcp-token

    br_mcp.py tools                         # list the tools
    br_mcp.py call board_active             # one call, JSON on stdout
    br_mcp.py call net_info '{"net":"GND"}'
    br_mcp.py call edit_batch @ops.json     # arguments from a file
    br_mcp.py batch ops.json                # a list of edit ops, sent in chunks
    br_mcp.py netlist > parts.json          # board_netlist, all pages joined

Pinning: with several browsers connected, live tools go to the most recently
focused page of the token's own browser. Pass --session <id> (from
`call board_sessions`) or --client <client_id prefix> to pin every call to one
page, so a script never edits the board someone else is looking at.

    from br_mcp import Client
    c = Client()                            # URL and token from the env
    c.call('edit_batch', {'ops': [...]})
"""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request

DEFAULT_URL = 'http://localhost:1336/api/mcp'


class McpError(RuntimeError):
    pass


class Client:
    def __init__(self, url: str | None = None, token: str | None = None,
                 session: str | None = None, client_prefix: str | None = None,
                 timeout: float = 180):
        self.url = url or os.environ.get('BOARDRIPPER_MCP_URL') or DEFAULT_URL
        self.token = token or os.environ.get('BOARDRIPPER_MCP_TOKEN') or _token_file()
        if not self.token:
            raise McpError('no token: set BOARDRIPPER_MCP_TOKEN (Settings ▸ Integrations ▸ MCP)')
        self.timeout = timeout
        self.sid: str | None = None
        self._id = 0
        self.session = session
        if client_prefix and not session:
            self.session = self.find_session(client_prefix)

    # ── transport ──────────────────────────────────────────────────────
    def _post(self, body: dict) -> list[dict]:
        h = {'Content-Type': 'application/json',
             'Accept': 'application/json, text/event-stream',
             'Authorization': 'Bearer ' + self.token}
        if self.sid:
            h['Mcp-Session-Id'] = self.sid
        req = urllib.request.Request(self.url, json.dumps(body).encode(), h)
        with urllib.request.urlopen(req, timeout=self.timeout) as r:
            self.sid = r.headers.get('Mcp-Session-Id') or self.sid
            txt = r.read().decode()
        msgs = [json.loads(l[5:]) for l in txt.splitlines() if l.startswith('data:')]
        if not msgs and txt.strip():
            msgs = [json.loads(txt)]
        return msgs

    def _init(self):
        self.sid = None
        self._post({'jsonrpc': '2.0', 'id': 0, 'method': 'initialize',
                    'params': {'protocolVersion': '2025-06-18', 'capabilities': {},
                               'clientInfo': {'name': 'br_mcp', 'version': '1'}}})
        self._post({'jsonrpc': '2.0', 'method': 'notifications/initialized'})

    def _rpc(self, method: str, params: dict) -> dict:
        if not self.sid:
            self._init()
        self._id += 1
        body = {'jsonrpc': '2.0', 'id': self._id, 'method': method, 'params': params}
        try:
            msgs = self._post(body)
        except urllib.error.HTTPError as e:
            if e.code in (400, 404):          # session expired on the server
                self._init()
                msgs = self._post(body)
            else:
                raise McpError(f'HTTP {e.code}: {e.read().decode(errors="replace")[:300]}') from e
        for m in msgs:
            if 'error' in m:
                raise McpError(json.dumps(m['error']))
            if 'result' in m:
                return m['result']
        raise McpError('no result in the reply')

    # ── API ────────────────────────────────────────────────────────────
    def tools(self) -> list[dict]:
        return self._rpc('tools/list', {})['tools']

    def call(self, tool: str, args: dict | None = None):
        """Call a tool; returns its structured result (or its text)."""
        args = dict(args or {})
        if self.session and tool not in ('board_sessions',):
            args.setdefault('session', self.session)
        r = self._rpc('tools/call', {'name': tool, 'arguments': args})
        if r.get('isError'):
            raise McpError(' '.join(c.get('text', '') for c in r.get('content', [])))
        if r.get('structuredContent') is not None:
            return r['structuredContent']
        texts = [c.get('text', '') for c in r.get('content', []) if c.get('type') == 'text']
        try:
            return json.loads(texts[0]) if len(texts) == 1 else texts
        except ValueError:
            return texts

    def find_session(self, client_prefix: str) -> str:
        for s in self.call('board_sessions')['sessions']:
            if s['client_id'].startswith(client_prefix):
                return s['session']
        raise McpError(f'no connected page whose client id starts with {client_prefix}')

    def batch(self, ops: list[dict], chunk: int = 2000) -> dict:
        """edit_batch in chunks; returns totals and every error with its op."""
        applied = failed = 0
        errors = []
        for i in range(0, len(ops), chunk):
            part = ops[i:i + chunk]
            r = self.call('edit_batch', {'ops': part})
            applied += r.get('applied', 0)
            failed += r.get('failed', 0)
            for e in r.get('errors', []):
                idx = e.get('index', -1) if isinstance(e, dict) else -1
                errors.append({'op': part[idx] if 0 <= idx < len(part) else None, 'error': e})
        return {'applied': applied, 'failed': failed, 'errors': errors}

    def netlist(self) -> list:
        parts, offset = [], 0
        while True:
            r = self.call('board_netlist', {'offset': offset})
            parts += r['parts']
            if not r.get('has_more'):
                return parts
            offset += len(r['parts'])


def _token_file() -> str | None:
    f = os.environ.get('BOARDRIPPER_MCP_TOKEN_FILE')
    if f and os.path.exists(os.path.expanduser(f)):
        return open(os.path.expanduser(f)).read().strip()
    return None


def _arg(s: str):
    if s.startswith('@'):
        return json.load(open(s[1:]))
    return json.loads(s)


def main(argv: list[str]) -> int:
    session = client = None
    rest = []
    it = iter(argv)
    for a in it:
        if a == '--session':
            session = next(it)
        elif a == '--client':
            client = next(it)
        elif a == '--url':
            os.environ['BOARDRIPPER_MCP_URL'] = next(it)
        else:
            rest.append(a)
    if not rest or rest[0] in ('-h', '--help'):
        print(__doc__)
        return 0
    c = Client(session=session, client_prefix=client)
    cmd = rest[0]
    if cmd == 'tools':
        for t in c.tools():
            print(f"{t['name']:22} {(t.get('description') or '').splitlines()[0][:100]}")
    elif cmd == 'call':
        print(json.dumps(c.call(rest[1], _arg(rest[2]) if len(rest) > 2 else {}), ensure_ascii=False, indent=1))
    elif cmd == 'batch':
        ops = _arg('@' + rest[1] if not rest[1].startswith('@') else rest[1])
        if isinstance(ops, dict):
            ops = ops.get('ops', [])
        print(json.dumps(c.batch(ops), ensure_ascii=False, indent=1))
    elif cmd == 'netlist':
        json.dump(c.netlist(), sys.stdout, ensure_ascii=False)
    else:
        print(f'unknown command {cmd}', file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
